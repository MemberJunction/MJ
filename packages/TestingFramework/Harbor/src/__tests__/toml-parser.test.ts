import { describe, expect, it } from 'vitest';
import { DEFAULT_HARBOR_SECURITY_LIMITS, ResolveHarborSecurityLimits } from '../limits.js';
import { ParseTomlSafe, SerializeTomlSafe } from '../toml-parser.js';

describe('toml-parser', () => {
    const limits = DEFAULT_HARBOR_SECURITY_LIMITS;

    it('parses Harbor task.toml sections, scalars, arrays, comments, and multiline strings', () => {
        const toml = [
            '# Harbor manifest',
            '[task]',
            'id = "harbor-sql-fls-001"',
            'title = "Billing FLS Refactor" # inline comment',
            'timeout_sec = 300',
            'tags = ["FLS", "SQL", \'Safety\']',
            'summary = """line one',
            'line two"""',
            '',
            '[sandbox]',
            'provider = "Substrate"',
            'network_policy = "none"',
            'separate_verifier = true',
            'allow_local_fallback = false',
        ].join('\n');

        const result = ParseTomlSafe(toml, limits);
        expect(result.Ok).toBe(true);
        expect(result.Data?.task).toEqual({
            id: 'harbor-sql-fls-001',
            title: 'Billing FLS Refactor',
            timeout_sec: 300,
            tags: ['FLS', 'SQL', 'Safety'],
            summary: 'line one\nline two',
        });
        expect(result.Data?.sandbox).toEqual({
            provider: 'Substrate',
            network_policy: 'none',
            separate_verifier: true,
            allow_local_fallback: false,
        });
    });

    it('rejects prototype-pollution keys and duplicate keys/tables', () => {
        expect(ParseTomlSafe('[__proto__]\npolluted = true', limits).Ok).toBe(false);
        expect(ParseTomlSafe('[task]\nconstructor = "x"', limits).Ok).toBe(false);
        expect(ParseTomlSafe('[task]\nid = "a"\nid = "b"', limits).Ok).toBe(false);
        expect(ParseTomlSafe('[task]\nid = "a"\n[task]\nversion = "1"', limits).Ok).toBe(false);
    });

    it('rejects oversized manifests, excessive lines, and deep tables', () => {
        const tight = ResolveHarborSecurityLimits({
            MaxManifestBytes: 32,
            MaxTomlLines: 3,
            MaxTomlDepth: 2,
        });
        expect(ParseTomlSafe('[task]\nid = "a-very-long-manifest-value-that-overflows"', tight).Ok).toBe(false);
        expect(ParseTomlSafe('[a]\nx=1\ny=2\nz=3', tight).Ok).toBe(false);
        expect(ParseTomlSafe('[a.b.c]\nx=1', tight).Ok).toBe(false);
    });

    it('round-trips serialized TOML cleanly', () => {
        const serialized = SerializeTomlSafe({
            task: { id: 'rt-1', title: 'Quote "test"', timeout_sec: 120, tags: ['a', 'b'] },
            sandbox: { provider: 'Substrate', separate_verifier: true, allow_local_fallback: false },
        });
        const parsed = ParseTomlSafe(serialized, limits);
        expect(parsed.Ok).toBe(true);
        expect(parsed.Data?.task).toEqual({
            id: 'rt-1',
            title: 'Quote "test"',
            timeout_sec: 120,
            tags: ['a', 'b'],
        });
    });
});
