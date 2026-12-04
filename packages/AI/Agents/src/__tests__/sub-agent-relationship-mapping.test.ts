/**
 * A related sub-agent's input and output mappings, applied through the real PayloadManager the way
 * the single and parallel dispatch paths apply them.
 *
 * Covers the opt-in `merge: "replace"` entry (an item the sub-agent dropped is gone afterwards),
 * the default position-by-position update it leaves unchanged, and `*` meaning the whole payload in
 * both directions.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LogError } from '@memberjunction/core';
import { AgentStepDispatcher } from '../AgentStepDispatcher';
import { PayloadManager } from '../PayloadManager';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogError: vi.fn(), LogStatus: vi.fn() };
});

type Payload = Record<string, unknown>;

const dispatcher = new AgentStepDispatcher();
const payloadManager = new PayloadManager();

/** Maps the sub-agent result back into the parent the way the related dispatch paths do. */
function mergeBack(parent: Payload, subAgentResult: Payload, mapping: Record<string, unknown>): Payload {
    const change = dispatcher.ApplySubAgentOutputMapping<Payload>(subAgentResult, parent, JSON.stringify(mapping));
    if (!change) {
        return parent;
    }
    return payloadManager.applyAgentChangeRequest<Payload>(parent, change, {
        validateChanges: true,
        logChanges: false,
        analyzeChanges: true,
        generateDiff: true,
        agentName: 'Specialist (related agent mapping)',
    }).result;
}

beforeEach(() => {
    vi.mocked(LogError).mockClear();
});

describe('SubAgentOutputMapping: update (string entries, the default)', () => {
    it('merges an array position by position, so a removed item is not removed', () => {
        const parent = { dependencies: ['a', 'b', 'c'] };
        expect(mergeBack(parent, { dependencies: ['a', 'c'] }, { dependencies: 'dependencies' })).toEqual({
            dependencies: ['a', 'c', 'c'],
        });
    });

    it('treats { to, merge: "update" } exactly like the string form', () => {
        const parent = { dependencies: ['a', 'b', 'c'], title: 'kept' };
        const fromString = mergeBack(parent, { dependencies: ['a', 'c'] }, { dependencies: 'dependencies' });
        const fromObject = mergeBack(parent, { dependencies: ['a', 'c'] }, { dependencies: { to: 'dependencies', merge: 'update' } });
        expect(fromObject).toEqual(fromString);
    });

    it('returns the same change request shape for string entries as before', () => {
        const change = dispatcher.ApplySubAgentOutputMapping<Payload>(
            { analysis: { riskScore: 88 } },
            {},
            JSON.stringify({ 'analysis.riskScore': 'summary.score' })
        );
        expect(change).toEqual({ updateElements: { summary: { score: 88 } } });
    });
});

describe('SubAgentOutputMapping: merge "replace"', () => {
    it('removes an item the sub-agent dropped from an array', () => {
        const parent = { dependencies: ['a', 'b', 'c'], technicalDesign: 'v1' };
        const merged = mergeBack(
            parent,
            { dependencies: ['a', 'c'], technicalDesign: 'v2' },
            { dependencies: { to: 'dependencies', merge: 'replace' }, technicalDesign: 'technicalDesign' }
        );
        expect(merged).toEqual({ dependencies: ['a', 'c'], technicalDesign: 'v2' });
    });

    it('replaces an array of objects, dropping removed elements and removed keys', () => {
        const parent = {
            components: [
                { id: 1, name: 'one', note: 'stale' },
                { id: 2, name: 'two' },
                { id: 3, name: 'three' },
            ],
        };
        const merged = mergeBack(
            parent,
            { components: [{ id: 1, name: 'ONE' }, { id: 3, name: 'three' }] },
            { components: { to: 'components', merge: 'replace' } }
        );
        expect(merged).toEqual({ components: [{ id: 1, name: 'ONE' }, { id: 3, name: 'three' }] });
    });

    it('replaces only at a nested target path, keeping the siblings around it', () => {
        const parent = { spec: { dependencies: ['a', 'b', 'c'], title: 'Dashboard', meta: { v: 1 } }, other: true };
        const merged = mergeBack(
            parent,
            { deps: ['b'] },
            { deps: { to: 'spec.dependencies', merge: 'replace' } }
        );
        expect(merged).toEqual({ spec: { dependencies: ['b'], title: 'Dashboard', meta: { v: 1 } }, other: true });
    });

    it('creates the objects along a nested target path the parent does not have yet', () => {
        const merged = mergeBack({ other: 1 }, { deps: ['x'] }, { deps: { to: 'spec.dependencies', merge: 'replace' } });
        expect(merged).toEqual({ other: 1, spec: { dependencies: ['x'] } });
    });

    it('applies replace and update entries of one mapping together', () => {
        const parent = { list: [1, 2, 3], counts: [10, 20, 30] };
        const merged = mergeBack(
            parent,
            { list: [1], counts: [99] },
            { list: { to: 'list', merge: 'replace' }, counts: 'counts' }
        );
        expect(merged).toEqual({ list: [1], counts: [99, 20, 30] });
    });
});

describe('SubAgentOutputMapping: the "*" whole result', () => {
    it('{"*": "*"} merges the result at the payload root instead of under a literal "*" key', () => {
        const parent = { keep: 'yes', list: [1, 2, 3] };
        const merged = mergeBack(parent, { list: [9], added: true }, { '*': '*' });
        expect(merged).toEqual({ keep: 'yes', list: [9, 2, 3], added: true });
        expect(merged).not.toHaveProperty('*');
    });

    it('{"*": {"to": "*", "merge": "replace"}} makes the parent payload the result', () => {
        const parent = { keep: 'no', list: [1, 2, 3] };
        const merged = mergeBack(parent, { list: [9], added: true }, { '*': { to: '*', merge: 'replace' } });
        expect(merged).toEqual({ list: [9], added: true });
    });

    it('{"*": "someKey"} still puts the whole result under that key', () => {
        const parent = { keep: 1 };
        const merged = mergeBack(parent, { a: 1, b: [2] }, { '*': 'schemaResearch' });
        expect(merged).toEqual({ keep: 1, schemaResearch: { a: 1, b: [2] } });
    });

    it('a sub-agent path mapped to "*" applies that object at the root', () => {
        const parent = { keep: 1, design: { old: true } };
        const merged = mergeBack(parent, { result: { design: { fresh: true } } }, { result: { to: '*', merge: 'replace' } });
        expect(merged).toEqual({ design: { fresh: true } });
    });

    it('refuses a "*" target for a value that is not an object, and logs why', () => {
        const change = dispatcher.ApplySubAgentOutputMapping<Payload>({ list: [1, 2] }, {}, JSON.stringify({ list: '*' }));
        expect(change).toBeNull();
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining("target '*' skipped"));
    });

    it('never writes a prototype key from the result at the root', () => {
        const result = JSON.parse('{"__proto__": {"polluted": true}, "safe": 1}') as Payload;
        const merged = mergeBack({}, result, { '*': { to: '*', merge: 'replace' } });
        expect(merged).toEqual({ safe: 1 });
        expect(({} as Payload).polluted).toBeUndefined();
    });
});

describe('SubAgentOutputMapping: "[]" appends', () => {
    it('appends the whole result to a list the parent already has', () => {
        const parent = { codeAnalysis: [{ file: 'a.ts', ok: true }] };
        const merged = mergeBack(parent, { file: 'b.ts', ok: false }, { '*': 'codeAnalysis[]' });
        expect(merged).toEqual({ codeAnalysis: [{ file: 'a.ts', ok: true }, { file: 'b.ts', ok: false }] });
    });

    it('creates the list when the parent does not have it', () => {
        expect(mergeBack({ keep: 1 }, { file: 'b.ts' }, { '*': 'codeAnalysis[]' })).toEqual({
            keep: 1,
            codeAnalysis: [{ file: 'b.ts' }],
        });
    });

    it('appends at a nested path next to an update of the same object', () => {
        const parent = { report: { items: ['x'], summary: 'old' } };
        const merged = mergeBack(parent, { item: 'y', summary: 'new' }, { item: 'report.items[]', summary: 'report.summary' });
        expect(merged).toEqual({ report: { items: ['x', 'y'], summary: 'new' } });
    });
});

describe('SubAgentOutputMapping: entries that cannot be used', () => {
    it('skips a bad entry with a logged reason and still applies the rest', () => {
        const change = dispatcher.ApplySubAgentOutputMapping<Payload>(
            { a: 1, b: 2, c: 3, d: 4 },
            {},
            JSON.stringify({
                a: { to: 'a', merge: 'overwrite' },
                b: { merge: 'replace' },
                c: { to: 'list[]', merge: 'replace' },
                d: 'd',
            })
        );
        expect(change).toEqual({ updateElements: { d: 4 } });
        expect(vi.mocked(LogError)).toHaveBeenCalledTimes(3);
    });
});

describe('Mapping source paths that name a prototype key', () => {
    it('output mapping: skips the entry with a logged reason and still applies the rest', () => {
        const change = dispatcher.ApplySubAgentOutputMapping<Payload>(
            { ok: 1 },
            {},
            '{"__proto__": "leak", "constructor.prototype": "leak2", "ok": "ok"}'
        );
        expect(change).toEqual({ updateElements: { ok: 1 } });
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining("'__proto__' skipped"));
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining("'constructor.prototype' skipped"));
    });

    it('input mapping: never copies Object.prototype into the sub-agent payload', () => {
        const mapping = '{"__proto__": "leak", "a.__proto__[0]": "leak2", "safe": "safe"}';
        const mapped = dispatcher.ApplySubAgentInputMapping({ safe: 1, a: {} }, mapping);
        expect(mapped).toEqual({ safe: 1 });
        expect(mapped).not.toHaveProperty('leak');
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining("'__proto__' skipped"));
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining("'a.__proto__[0]' skipped"));
    });
});

describe('SubAgentInputMapping', () => {
    it('{"*": "*"} starts the sub-agent with the whole parent payload', () => {
        const parent = { spec: { title: 'x' }, list: [1, 2] };
        expect(dispatcher.ApplySubAgentInputMapping(parent, JSON.stringify({ '*': '*' }))).toEqual(parent);
    });

    it('{"*": "*"} combines with other entries, which can add or override keys', () => {
        const parent = { spec: { title: 'x' }, mode: 'draft' };
        const mapped = dispatcher.ApplySubAgentInputMapping(parent, JSON.stringify({ '*': '*', 'spec.title': 'title' }));
        expect(mapped).toEqual({ spec: { title: 'x' }, mode: 'draft', title: 'x' });
    });

    it('{"*": "someKey"} still puts the whole parent payload under that key', () => {
        const parent = { a: 1 };
        expect(dispatcher.ApplySubAgentInputMapping(parent, JSON.stringify({ '*': 'context' }))).toEqual({ context: { a: 1 } });
    });

    it('{"*": "*"} over an empty parent payload maps nothing', () => {
        expect(dispatcher.ApplySubAgentInputMapping({}, JSON.stringify({ '*': '*' }))).toBeNull();
    });
});
