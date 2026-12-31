import { describe, expect, it } from 'vitest';
import { verifyPair } from '../ci-compiler-reuse.mjs';

describe('compiler reuse pilot', () => {
    const clean = { status: 0, diagnostics: '', digest: 'baseline', emitted: 4 };
    const seeded = { ...clean, emitted: 0 };
    const broken = { status: 2, diagnostics: "error TS2305: Module has no exported member 'CompilerReuseProbe'." };

    it('requires a real clean emit and byte-identical seeded output with no re-emission', () => {
        expect(() => verifyPair(seeded, clean, false)).not.toThrow();
        expect(() => verifyPair(seeded, seeded, false)).toThrow();
        expect(() => verifyPair(clean, clean, false)).toThrow();
        expect(() => verifyPair({ ...seeded, digest: 'stale' }, clean, false)).toThrow();
    });

    it('requires the same missing export failure on both compiles', () => {
        expect(() => verifyPair(broken, broken, true)).not.toThrow();
        expect(() => verifyPair(seeded, broken, true)).toThrow();
        expect(() => verifyPair(seeded, clean, true)).toThrow();
        expect(() => verifyPair({ ...broken, diagnostics: 'different' }, broken, true)).toThrow();
        const unrelated = { ...broken, diagnostics: 'error TS2305: unrelated export' };
        expect(() => verifyPair(unrelated, unrelated, true)).toThrow();
    });
});
