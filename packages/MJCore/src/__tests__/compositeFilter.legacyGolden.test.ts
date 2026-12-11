/**
 * Legacy golden parity test for `CompositeFilter` and `CompositeFilterSQLCompiler`.
 *
 * Every expected output in `fixtures/compositeFilter.legacyGolden.json` was generated
 * directly from MJ BASE commit `fcd9228612c13eba3897bc0ba6cade7003b67b4c` — never
 * hand-typed — covering all 17 operators × 4 field types × scalar, array, and plain-object
 * values, odd top-level shapes, nested groups, `allowSourcePrefix`, and
 * `coerceNullBooleanToFalse` across both SQL Server and PostgreSQL.
 *
 * Any input containing no new node kind (`RelatedFilterDescriptor` / `ListFilterDescriptor`)
 * and no valid `RelativeDateValue` MUST match BASE verbatim (including exact errors).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    CanonicalCompositeFilterKey,
    CompositeFilter,
    CompositeFilterSQLCompiler,
    EntityFieldInfo,
    EntityInfo,
    type CompositeFilterDescriptor,
} from '../index';

interface GoldenOutcome {
    ok?: unknown;
    err?: string;
}

interface GoldenCase {
    id: string;
    filter: unknown;
    allowSourcePrefix: boolean;
    coerceNullBooleanToFalse: boolean;
    compile: Record<'sqlserver' | 'postgresql', GoldenOutcome>;
    compileLiteral: Record<'sqlserver' | 'postgresql', GoldenOutcome>;
    evaluate: GoldenOutcome;
    canonicalKey: GoldenOutcome;
    fromJsonToJson: GoldenOutcome;
}

interface GoldenFixture {
    meta: {
        baseCommit: string;
        generator: string;
        caseCount: number;
    };
    cases: GoldenCase[];
}

function makeField(Name: string, TSType: string, Type: string): EntityFieldInfo {
    const f = new EntityFieldInfo({
        ID: `field-${Name}`,
        Name,
        Sequence: 1,
        Type,
        AllowsNull: true,
    });
    Object.defineProperty(f, 'TSType', { value: TSType, configurable: true });
    return f;
}

function buildOrdersEntity(): EntityInfo {
    const entity = new EntityInfo({
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Orders',
        BaseTable: 'Order',
        BaseView: 'vwOrders',
        SchemaName: 'sales',
    });
    Object.defineProperty(entity, '_fields', {
        writable: true,
        configurable: true,
        value: [
            makeField('Status', 'string', 'nvarchar'),
            makeField('Total', 'number', 'decimal'),
            makeField('IsPriority', 'boolean', 'bit'),
            makeField('OrderedAt', 'Date', 'datetimeoffset'),
        ],
    });
    return entity;
}

function normalizeDates(v: unknown): unknown {
    if (v instanceof Date) {
        return { __date__: Number.isNaN(v.getTime()) ? 'NaN' : v.toISOString() };
    }
    if (Array.isArray(v)) {
        return v.map(normalizeDates);
    }
    if (v && typeof v === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
            out[k] = normalizeDates(val);
        }
        return out;
    }
    return v;
}

function capture(fn: () => unknown): GoldenOutcome {
    try {
        return { ok: normalizeDates(fn()) };
    } catch (err) {
        return { err: String((err as Error)?.message ?? err) };
    }
}

const here = dirname(fileURLToPath(import.meta.url));
const fixture: GoldenFixture = JSON.parse(
    readFileSync(join(here, 'fixtures', 'compositeFilter.legacyGolden.json'), 'utf8'),
);

const evalRow = {
    '': {
        Status: 'Open',
        Total: 150,
        IsPriority: true,
        OrderedAt: '2026-06-15T12:00:00.000Z',
    },
};

describe('CompositeFilter legacy golden parity (recorded from BASE fcd9228612c)', () => {
    const entity = buildOrdersEntity();

    it('matches BASE verbatim across all 370 recorded legacy cases for Compile, CompileLiteral, Evaluate, CanonicalKey, and FromJSON/ToJSON', () => {
        expect(fixture.meta.baseCommit).toBe('fcd9228612c13eba3897bc0ba6cade7003b67b4c');
        expect(fixture.cases.length).toBeGreaterThanOrEqual(350);

        const diffs: Array<{ id: string; op: string; expected: unknown; actual: unknown }> = [];

        for (const c of fixture.cases) {
            const filter = c.filter as CompositeFilterDescriptor;
            for (const platform of ['sqlserver', 'postgresql'] as const) {
                const opts = {
                    platform,
                    allowSourcePrefix: c.allowSourcePrefix,
                    coerceNullBooleanToFalse: c.coerceNullBooleanToFalse,
                };
                const actualCompile = capture(() => CompositeFilterSQLCompiler.Compile(filter, entity, opts));
                if (JSON.stringify(actualCompile) !== JSON.stringify(c.compile[platform])) {
                    diffs.push({ id: c.id, op: `Compile:${platform}`, expected: c.compile[platform], actual: actualCompile });
                }
                const actualLiteral = capture(() => CompositeFilterSQLCompiler.CompileLiteral(filter, entity, opts));
                if (JSON.stringify(actualLiteral) !== JSON.stringify(c.compileLiteral[platform])) {
                    diffs.push({ id: c.id, op: `CompileLiteral:${platform}`, expected: c.compileLiteral[platform], actual: actualLiteral });
                }
            }

            const actualEval = capture(() => CompositeFilter.FromDescriptor(filter).Evaluate(evalRow));
            if (JSON.stringify(actualEval) !== JSON.stringify(c.evaluate)) {
                diffs.push({ id: c.id, op: 'Evaluate', expected: c.evaluate, actual: actualEval });
            }

            const actualKey = capture(() => CanonicalCompositeFilterKey(filter));
            if (JSON.stringify(actualKey) !== JSON.stringify(c.canonicalKey)) {
                diffs.push({ id: c.id, op: 'CanonicalCompositeFilterKey', expected: c.canonicalKey, actual: actualKey });
            }

            const actualJson = capture(() => {
                const parsed = CompositeFilter.FromJSON(JSON.stringify(c.filter));
                return { isEmpty: parsed.IsEmpty, json: parsed.ToJSON() };
            });
            if (JSON.stringify(actualJson) !== JSON.stringify(c.fromJsonToJson)) {
                diffs.push({ id: c.id, op: 'FromJSON/ToJSON', expected: c.fromJsonToJson, actual: actualJson });
            }
        }

        expect(diffs).toEqual([]);
    });
});
