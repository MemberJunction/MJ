/**
 * `GetReferencedFields` answers "which record fields must be present before this expression runs". A name it
 * misses is read as blank with nothing to say why, and a name it invents is asked for and stored, so it is
 * checked against the evaluator itself and not only against expected lists.
 */
import { describe, expect, it } from 'vitest';
import { FieldTransformEngine } from '../fieldRules/FieldTransformEngine';
import { SAFE_FORMULA_HELPER_NAMES } from '../fieldRules/SafeFormulaHelpers';

describe('FieldTransformEngine.GetReferencedFields', () => {
    const engine = new FieldTransformEngine();

    it.each<[string, string[]]>([
        ['fields.tier', ['tier']],
        ['fields?.tier', ['tier']],
        ['fields /*note*/ .tier', ['tier']],
        ["fields['tier']", ['tier']],
        ["fields?.['tier']", ['tier']],
        ["(fields)['tier']", ['tier']],
        ["fields[('tier')]", ['tier']],
        ['fields[123]', ['123']],
        [String.raw`fields['tier']`, ['tier']],
        [String.raw`fields['it\'s']`, ["it's"]],
        ["fields[' padded ']", [' padded ']],
        ['fields.$ref + fields._id + fields.größe', ['$ref', '_id', 'größe']],
        ['(fields ?? value).tier', ['tier']],
        ['(fields.a ? value : fields).tier', ['tier', 'a']],
        ['COALESCE(value, fields).tier', ['tier']],
        ['COALESCE(value, value ?? fields).tier', ['tier']],
        ["IF(fields.a, fields, value)['tier']", ['tier', 'a']],
        ['IF(value, value, fields).tier', ['tier']],
        ['IF(fields, value, value).tier', []],
        ['(value && fields).tier', ['tier']],
        ['(fields && fields.tags).length', ['tags']],
        ['(value || fields).tier', ['tier']],
        ['CONCAT(fields).length', []],
        ['[value].map(fields => COALESCE(value, fields).tier)', []],
        ['fields.address.city', ['address']],
        ['fields.b + fields.a + fields.b', ['b', 'a']],
    ])('reads the name out of %s', (expression, expected) => {
        expect(engine.GetReferencedFields(expression)).toEqual(expected);
    });

    it.each<[string, string[]]>([
        ["fields.upgraded ? (fields)['tier'] ?? '' : value", ['upgraded', 'tier']],
        ["fields.a + ', it is ' + fields.b.trim()", ['a', 'b']],
        ["COALESCE(fields.a, -fields.b, [fields.c], fields.d === 1, '')", ['a', 'b', 'c', 'd']],
        ['JSON.stringify([fields.a, typeof fields.b])', ['a', 'b']],
        ["fields.tags.map(t => t + fields.suffix).join(',')", ['tags', 'suffix']],
    ])('finds every read in %s', (expression, expected) => {
        expect(engine.GetReferencedFields(expression)).toEqual(expected);
    });

    it('stops at a callback parameter called fields, and only inside that callback', () => {
        expect(engine.GetReferencedFields('fields.rows.map(fields => fields.inner)')).toEqual(['rows']);
        expect(engine.GetReferencedFields('[value].map(fields => [1].map(x => fields.inner))')).toEqual([]);
        expect(engine.GetReferencedFields('[value].map(fields => fields.inner).concat(fields.outer)')).toEqual(['outer']);
    });

    it.each([
        "'fields.private_note'", '"see fields[\'private_note\']"',
        'value.trim()', 'value.fields.a', 'fields.trim()', 'Object.values(fields)',
    ])('finds no field in %s', expression => {
        expect(engine.GetReferencedFields(expression)).toEqual([]);
    });

    it.each(['', 'fields.', "fields.hasOwnProperty('tier')", 'fields[value]', 'process.env.a + fields.tier', 'fields.constructor', '`${fields.tier}`'])(
        'finds nothing in %s, which the engine refuses to run', expression => {
            expect(engine.Compile(expression)).toBeInstanceOf(Error);
            expect(engine.GetReferencedFields(expression)).toEqual([]);
        });

    it.each([
        "fields.upgraded ? (fields)['tier'] ?? '' : value",
        String.raw`fields[('a')] + fields[123] + fields['tier'] + (fields || value).z`,
        'fields.rows.map(fields => fields.inner).length + fields.outer',
        '(fields && fields.rows).length',
        "COALESCE(value, fields).tier ?? IF(value, 'none', fields).z",
    ])('names exactly the record keys the evaluator looks up in %s', expression => {
        expect(new Set(engine.GetReferencedFields(expression))).toEqual(keysLookedUp(expression, undefined));
    });

    it.each([
        ...SAFE_FORMULA_HELPER_NAMES,
        'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Number', 'String', 'Boolean',
    ])('knows whether %s can return the record it is given', helper => {
        for (const args of ['fields', 'fields, value, value', 'value, fields, value', 'value, value, fields']) {
            const expression = `${helper}(${args})?.probe`;
            const reads = [undefined, 1].some(value => keysLookedUp(expression, value).has('probe'));
            expect([expression, engine.GetReferencedFields(expression)]).toEqual([expression, reads ? ['probe'] : []]);
        }
    });

    /** The record keys the evaluator really looks up when it runs an expression. */
    function keysLookedUp(expression: string, value: unknown): Set<string> {
        const read = new Set<string>();
        const record = new Proxy<Record<string, unknown>>({ upgraded: true, rows: [{ inner: 1 }] }, {
            getOwnPropertyDescriptor(target, key) {
                read.add(String(key));
                return Reflect.getOwnPropertyDescriptor(target, key);
            },
        });
        engine.Evaluate(expression, value, record);
        return read;
    }
});
