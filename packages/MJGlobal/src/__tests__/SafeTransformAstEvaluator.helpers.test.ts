import { describe, expect, it } from 'vitest';
import { FieldTransformEngine } from '../fieldRules/FieldTransformEngine';
import { SAFE_FORMULA_HELPER_NAMES } from '../fieldRules/SafeFormulaHelpers';

describe('SafeTransformAstEvaluator — Pure Formula Helpers', () => {
    const engine = new FieldTransformEngine();

    it('exposes all documented date, null, math, and string helper names', () => {
        for (const name of [
            'ADD_DAYS', 'ADD_MONTHS', 'ADD_YEARS', 'TODAY', 'NOW', 'DATE', 'DIFF_DAYS',
            'COALESCE', 'IF', 'IS_EMPTY',
            'ROUND', 'ABS', 'FLOOR', 'CEIL', 'MIN', 'MAX', 'CLAMP',
            'UPPER', 'LOWER', 'TRIM', 'CONCAT', 'REPLACE', 'LEFT', 'RIGHT', 'LEN',
        ]) {
            expect(SAFE_FORMULA_HELPER_NAMES).toContain(name);
        }
    });

    it('evaluates date helpers cleanly without eval or NewExpression', () => {
        const today = engine.Evaluate('TODAY()', undefined, {});
        expect(String(today)).toMatch(/^\d{4}-\d{2}-\d{2}$/);

        const now = engine.Evaluate('NOW()', undefined, {});
        expect(String(now)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

        expect(engine.Evaluate("DATE('2026-12-24T18:30:00Z')", undefined, {})).toBe('2026-12-24');
        expect(engine.Evaluate("ADD_DAYS('2026-12-24', 14)", undefined, {})).toBe('2027-01-07');
        expect(engine.Evaluate("ADD_DAYS('2026-01-05', -10)", undefined, {})).toBe('2025-12-26');
        expect(engine.Evaluate("ADD_MONTHS('2026-01-31', 1)", undefined, {})).toBe('2026-02-28');
        expect(engine.Evaluate("ADD_MONTHS('2024-01-31', 1)", undefined, {})).toBe('2024-02-29');
        expect(engine.Evaluate("ADD_YEARS('2024-02-29', 1)", undefined, {})).toBe('2025-02-28');
        expect(engine.Evaluate("ADD_YEARS(fields.JoinDate, 1)", undefined, { JoinDate: '2025-04-12' })).toBe('2026-04-12');
        expect(engine.Evaluate("DIFF_DAYS('2026-12-31', '2026-12-24')", undefined, {})).toBe(7);
        expect(engine.Evaluate("ADD_DAYS(null, 5)", undefined, {})).toBeNull();
        expect(engine.Evaluate("ADD_DAYS('not-a-date', 5)", undefined, {})).toBeNull();
    });

    it('evaluates null, logic, and math helpers cleanly', () => {
        expect(engine.Evaluate("COALESCE(fields.Nick, fields.FirstName, 'Anon')", undefined, { Nick: null, FirstName: 'Maya' })).toBe('Maya');
        expect(engine.Evaluate("COALESCE(null, undefined)", undefined, {})).toBeNull();
        expect(engine.Evaluate("IF(fields.Score >= 80, 'VIP', 'Standard')", undefined, { Score: 85 })).toBe('VIP');
        expect(engine.Evaluate("IS_EMPTY('   ')", undefined, {})).toBe(true);
        expect(engine.Evaluate("IS_EMPTY('ok')", undefined, {})).toBe(false);

        expect(engine.Evaluate('ROUND(3.14159, 2)', undefined, {})).toBe(3.14);
        expect(engine.Evaluate('ROUND(3.5)', undefined, {})).toBe(4);
        expect(engine.Evaluate('ABS(-42.5)', undefined, {})).toBe(42.5);
        expect(engine.Evaluate('FLOOR(4.9)', undefined, {})).toBe(4);
        expect(engine.Evaluate('CEIL(4.1)', undefined, {})).toBe(5);
        expect(engine.Evaluate('MIN(10, 3, 7)', undefined, {})).toBe(3);
        expect(engine.Evaluate('MAX(10, 3, 7)', undefined, {})).toBe(10);
        expect(engine.Evaluate('CLAMP(150, 0, 100)', undefined, {})).toBe(100);
        expect(engine.Evaluate('ABS(null)', undefined, {})).toBeNull();
    });

    it('evaluates string helpers safely and rejects dangerous constructs', () => {
        expect(engine.Evaluate("UPPER(fields.Tier)", undefined, { Tier: 'gold' })).toBe('GOLD');
        expect(engine.Evaluate("LOWER('ACTIVE')", undefined, {})).toBe('active');
        expect(engine.Evaluate("TRIM('  hello  ')", undefined, {})).toBe('hello');
        expect(engine.Evaluate("CONCAT(TRIM(fields.FirstName), ' ', UPPER(fields.LastName))", undefined, { FirstName: ' Maya ', LastName: 'Chen' })).toBe('Maya CHEN');
        expect(engine.Evaluate("REPLACE('a-b-c', '-', '_')", undefined, {})).toBe('a_b_c');
        expect(engine.Evaluate("LEFT('MemberJunction', 6)", undefined, {})).toBe('Member');
        expect(engine.Evaluate("RIGHT('MemberJunction', 8)", undefined, {})).toBe('Junction');
        expect(engine.Evaluate("LEN('MemberJunction')", undefined, {})).toBe(14);
        expect(engine.Evaluate("LEN(null)", undefined, {})).toBe(0);
        expect(engine.Evaluate("LEN(undefined)", undefined, {})).toBe(0);
        expect(engine.Evaluate("LEN(fields.Items)", undefined, { Items: ['a', 'b', 'c'] })).toBe(3);
        expect(engine.Evaluate("IF(fields.LastName.endsWith('-y'), LEFT(fields.LastName, LEN(fields.LastName) - 2), fields.LastName)", undefined, { LastName: 'Chen-y' })).toBe('Chen');

        // Security invariants remain intact
        expect(engine.Compile("new Date()")).toBeInstanceOf(Error);
        expect(engine.Compile("eval('1+1')")).toBeInstanceOf(Error);
        expect(engine.Compile("Function('return 1')()")).toBeInstanceOf(Error);
        expect(engine.Compile("process.exit(1)")).toBeInstanceOf(Error);
    });

    it('enforces pre-allocation length bounds on CONCAT and REPLACE (F-8)', () => {
        const big = 'a'.repeat(20_000);
        expect(() => engine.Evaluate("CONCAT(fields.a, fields.a, fields.a, fields.a, fields.a, fields.a)", undefined, { a: big })).toThrow(/maximum length/);
        expect(() => engine.Evaluate("REPLACE(fields.s, 'a', fields.rep)", undefined, { s: 'a'.repeat(1000), rep: 'b'.repeat(200) })).toThrow(/maximum length/);
    });
});
