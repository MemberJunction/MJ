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

    it('round-trips backslash sequences without corrupting literal \\n, \\t, \\r, or \\" (F6)', () => {
        const cases = [
            'C:\\new\\test\\raw',
            'trailing\\',
            'double\\\\slash',
            'quote\\"and\\\\"end',
            'literal\\n\\t\\r\\b\\f',
            'actual\nline\ttab\rcr',
        ];
        for (const title of cases) {
            const serialized = SerializeTomlSafe({ task: { id: 'bs-test', title } });
            const parsed = ParseTomlSafe(serialized, limits);
            expect(parsed.Ok, `failed for ${JSON.stringify(title)}: ${parsed.Error}`).toBe(true);
            expect((parsed.Data?.task as { title: string }).title).toBe(title);
        }

        // Inline comment after escaped trailing backslash
        const withComment = ParseTomlSafe('[task]\nid = "c1"\ntitle = "foo\\\\" # trailing comment\n', limits);
        expect(withComment.Ok).toBe(true);
        expect((withComment.Data?.task as { title: string }).title).toBe('foo\\');

        // Unicode escapes
        const uni = ParseTomlSafe('[task]\nid = "u1"\ntitle = "\\u0041\\U0001F600"\n', limits);
        expect(uni.Ok).toBe(true);
        expect((uni.Data?.task as { title: string }).title).toBe('A😀');

        // Reject invalid escape sequences and adjacent quoted strings
        expect(ParseTomlSafe('[task]\nid = "bad"\ntitle = "\\q"\n', limits).Ok).toBe(false);
        expect(ParseTomlSafe('[task]\nid = "bad"\ntitle = "a" "b"\n', limits).Ok).toBe(false);
    });

    it('parses upstream Harbor multiline arrays, inline tables, author tables, and [[array.of.tables]] (F2)', () => {
        const toml = [
            'schema_version = "1.4"',
            '[task]',
            'name = "my-org/my-task"',
            'authors = [{ name = "Jane Doe", email = "jane@example.com" }]',
            '[environment]',
            'docker_image = "python:3.11-slim"',
            'env = { FOO = "bar", DEBUG = false }',
            'allowed_hosts = [',
            '  "pypi.org", # python packages',
            '  "files.pythonhosted.org",',
            ']',
            '[verifier]',
            'timeout_sec = 120.0',
            '[[verifier.collect]]',
            'path = "logs/out.json"',
            '',
        ].join('\n');

        const result = ParseTomlSafe(toml, limits);
        expect(result.Ok, result.Error).toBe(true);
        expect((result.Data?.task as { name: string }).name).toBe('my-org/my-task');
        expect((result.Data?.environment as { allowed_hosts: string[] }).allowed_hosts).toEqual([
            'pypi.org',
            'files.pythonhosted.org',
        ]);
        expect((result.Data?.environment as { env: { FOO: string; DEBUG: boolean } }).env).toEqual({
            FOO: 'bar',
            DEBUG: false,
        });
        expect((result.Data?.verifier as { collect: Array<{ path: string }> }).collect).toEqual([
            { path: 'logs/out.json' },
        ]);

        // Reject forbidden keys inside inline tables and array-of-tables headers
        expect(ParseTomlSafe('[env]\nbad = { __proto__ = "x" }', limits).Ok).toBe(false);
        expect(ParseTomlSafe('[[__proto__.items]]\nx = 1', limits).Ok).toBe(false);
    });

    it('rejects deeply nested TOML arrays at MaxTomlDepth without stack overflow (MR-3)', () => {
        const deep5000 = `${'['.repeat(5000)}${']'.repeat(5000)}`;
        const resTop = ParseTomlSafe(`x = ${deep5000}`, limits);
        expect(resTop.Ok).toBe(false);
        expect(resTop.Error).toMatch(/depth/i);

        const resInline = ParseTomlSafe(`t = { x = ${deep5000} }`, limits);
        expect(resInline.Ok).toBe(false);
        expect(resInline.Error).toMatch(/depth/i);

        const deep30000 = `${'['.repeat(30000)}${']'.repeat(30000)}`;
        const resHuge = ParseTomlSafe(`x = ${deep30000}`, limits);
        expect(resHuge.Ok).toBe(false);
        expect(resHuge.Error).toMatch(/depth/i);

        // Shallow nested arrays within MaxTomlDepth are still rejected cleanly
        const resShallowNested = ParseTomlSafe('x = [[1], [2]]', limits);
        expect(resShallowNested.Ok).toBe(false);
    });
});
