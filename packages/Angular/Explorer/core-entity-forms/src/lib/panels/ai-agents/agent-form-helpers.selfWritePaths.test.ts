import { describe, it, expect } from 'vitest';
import {
    FormatStringList,
    PatchAgentConfig,
    ReadAgentConfig,
} from './agent-form-helpers';

describe('AI Agent payload.*Paths string tolerance (#7352)', () => {
    describe('FormatStringList', () => {
        it('formats a JSON-encoded pretty-printed string array without throwing', () => {
            expect(FormatStringList('[\n  "ID"\n]')).toBe('ID');
        });

        it('formats a JSON-encoded multi-item string array', () => {
            expect(FormatStringList('["name", "description", "status"]')).toBe('name, description, status');
        });

        it('formats a JSON-encoded empty array as an empty string', () => {
            expect(FormatStringList('[]')).toBe('');
        });

        it('preserves normal array and empty/nullish behavior', () => {
            expect(FormatStringList(['customer.*', 'orderId'])).toBe('customer.*, orderId');
            expect(FormatStringList([])).toBe('');
            expect(FormatStringList(null)).toBe('');
            expect(FormatStringList(undefined)).toBe('');
            expect(FormatStringList('')).toBe('');
            expect(FormatStringList('   ')).toBe('');
            expect(FormatStringList('null')).toBe('');
        });

        it('does not throw on malformed JSON strings or raw path strings', () => {
            expect(FormatStringList('[unclosed')).toBe('[unclosed');
            expect(FormatStringList('*')).toBe('*');
            expect(FormatStringList('{"a":1}')).toBe('{"a":1}');
        });

        it('filters non-string elements and returns empty string for non-array/non-string runtime values', () => {
            const mixed = ['ID', 42, null, 'Name'] as unknown as readonly string[];
            expect(FormatStringList(mixed)).toBe('ID, Name');
            expect(FormatStringList(123 as unknown as readonly string[])).toBe('');
            expect(FormatStringList({ path: 'ID' } as unknown as readonly string[])).toBe('');
        });
    });

    describe('ReadAgentConfig', () => {
        it('normalizes JSON-encoded string arrays in Configuration.payload.*Paths to string[]', () => {
            const rec = {
                Configuration: JSON.stringify({
                    payload: {
                        downstreamPaths: '["context.*"]',
                        upstreamPaths: '[\n  "result.*",\n  "summary"\n]',
                        selfReadPaths: '[]',
                        selfWritePaths: '[\n  "ID"\n]',
                    },
                }),
            };

            const cfg = ReadAgentConfig(rec);
            expect(cfg.payload?.downstreamPaths).toEqual(['context.*']);
            expect(cfg.payload?.upstreamPaths).toEqual(['result.*', 'summary']);
            expect(cfg.payload?.selfReadPaths).toEqual([]);
            expect(cfg.payload?.selfWritePaths).toEqual(['ID']);
            expect(FormatStringList(cfg.payload?.selfWritePaths)).toBe('ID');
        });

        it('does not coerce whitespace, malformed JSON, or non-array JSON into empty arrays', () => {
            const rec = {
                Configuration: JSON.stringify({
                    payload: {
                        downstreamPaths: '   ',
                        upstreamPaths: '[broken',
                        selfReadPaths: '{"not":"an array"}',
                        selfWritePaths: '["ID"]',
                    },
                }),
            };

            const cfg = ReadAgentConfig(rec);
            expect(cfg.payload?.downstreamPaths).toBe('   ');
            expect(cfg.payload?.upstreamPaths).toBe('[broken');
            expect(cfg.payload?.selfReadPaths).toBe('{"not":"an array"}');
            expect(cfg.payload?.selfWritePaths).toEqual(['ID']);
            expect(FormatStringList(cfg.payload?.upstreamPaths)).toBe('[broken');
        });

        it('filters non-string entries when normalizing a JSON-encoded mixed array', () => {
            const rec = {
                Configuration: JSON.stringify({
                    payload: {
                        selfWritePaths: '["ID", 123, null, "Status"]',
                    },
                }),
            };

            expect(ReadAgentConfig(rec).payload?.selfWritePaths).toEqual(['ID', 'Status']);
        });
    });

    describe('PatchAgentConfig', () => {
        it('normalizes a JSON-encoded selfWritePaths string back to an array when patching another field', () => {
            const rec: { Configuration: string | null } = {
                Configuration: JSON.stringify({
                    payload: {
                        selfWritePaths: '[\n  "ID"\n]',
                    },
                }),
            };

            PatchAgentConfig(rec, (draft) => {
                draft.execution = { supportsPlanMode: false };
            });

            const reparsed: { payload?: { selfWritePaths?: unknown }; execution?: { supportsPlanMode?: boolean } } =
                JSON.parse(rec.Configuration ?? '{}');
            expect(reparsed.payload?.selfWritePaths).toEqual(['ID']);
            expect(reparsed.execution?.supportsPlanMode).toBe(false);
        });
    });
});
