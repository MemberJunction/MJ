import { describe, expect, it } from 'vitest';
import {
    ComponentTypeToValueType,
    IsTypeCompatible,
    MappingProblem,
} from '../dashboard-properties';
import { ComponentPartInterface } from '../dashboard-part-interfaces';

describe('ComponentTypeToValueType (S1D-AC-1 TypeScript expression parser)', () => {
    it('maps empty, null, undefined, and any to "any"', () => {
        expect(ComponentTypeToValueType(undefined)).toBe('any');
        expect(ComponentTypeToValueType(null)).toBe('any');
        expect(ComponentTypeToValueType('')).toBe('any');
        expect(ComponentTypeToValueType('   ')).toBe('any');
        expect(ComponentTypeToValueType('any')).toBe('any');
        expect(ComponentTypeToValueType('ANY')).toBe('any');
    });

    it('maps primitive scalar types including Date, boolean, UUID, and Guid', () => {
        expect(ComponentTypeToValueType('string')).toBe('string');
        expect(ComponentTypeToValueType('number')).toBe('number');
        expect(ComponentTypeToValueType('bigint')).toBe('number');
        expect(ComponentTypeToValueType('boolean')).toBe('boolean');
        expect(ComponentTypeToValueType('Date')).toBe('date');
        expect(ComponentTypeToValueType('date')).toBe('date');
        expect(ComponentTypeToValueType('UUID')).toBe('uuid');
        expect(ComponentTypeToValueType('Guid')).toBe('uuid');
        expect(ComponentTypeToValueType('uuid')).toBe('uuid');
    });

    it('maps string literal unions to "string"', () => {
        expect(ComponentTypeToValueType("'sm' | 'md' | 'lg'")).toBe('string');
        expect(ComponentTypeToValueType('"asc" | "desc"')).toBe('string');
        expect(ComponentTypeToValueType("| 'primary' | 'secondary'")).toBe('string');
        expect(ComponentTypeToValueType("'a|b' | 'c'")).toBe('string');
        expect(ComponentTypeToValueType("string | 'custom'")).toBe('string');
        expect(ComponentTypeToValueType("('sm' | 'md') | (string & Record<never, never>)"))
            .toBe('string');
    });

    it('maps numeric literal unions to "number"', () => {
        expect(ComponentTypeToValueType('1 | 2 | 3')).toBe('number');
        expect(ComponentTypeToValueType('-1 | 0 | 1.5')).toBe('number');
        expect(ComponentTypeToValueType('number | 0')).toBe('number');
    });

    it('maps boolean literal unions to "boolean"', () => {
        expect(ComponentTypeToValueType('true | false')).toBe('boolean');
        expect(ComponentTypeToValueType('true')).toBe('boolean');
    });

    it('strips nullable and optional union branches (null, undefined, void)', () => {
        expect(ComponentTypeToValueType('string | null')).toBe('string');
        expect(ComponentTypeToValueType('string | undefined')).toBe('string');
        expect(ComponentTypeToValueType('number | undefined')).toBe('number');
        expect(ComponentTypeToValueType('number | null | undefined')).toBe('number');
        expect(ComponentTypeToValueType('Date | null')).toBe('date');
        expect(ComponentTypeToValueType('Date | undefined')).toBe('date');
        expect(ComponentTypeToValueType('boolean | null')).toBe('boolean');
        expect(ComponentTypeToValueType('UUID | null | undefined')).toBe('uuid');
        expect(ComponentTypeToValueType("('sm' | 'md') | null")).toBe('string');
    });

    it('maps objects, arrays, functions, tuples, and nullish-only types to "unsupported"', () => {
        expect(ComponentTypeToValueType('object')).toBe('unsupported');
        expect(ComponentTypeToValueType('{ id: string; count: number }')).toBe('unsupported');
        expect(ComponentTypeToValueType('Record<string, unknown>')).toBe('unsupported');
        expect(ComponentTypeToValueType('Array<string>')).toBe('unsupported');
        expect(ComponentTypeToValueType('Array<string | number>')).toBe('unsupported');
        expect(ComponentTypeToValueType('string[]')).toBe('unsupported');
        expect(ComponentTypeToValueType('readonly string[]')).toBe('unsupported');
        expect(ComponentTypeToValueType('string[] | null')).toBe('unsupported');
        expect(ComponentTypeToValueType('[string, number]')).toBe('unsupported');
        expect(ComponentTypeToValueType('Function')).toBe('unsupported');
        expect(ComponentTypeToValueType('(id: string) => void')).toBe('unsupported');
        expect(ComponentTypeToValueType('(a: string | number) => Promise<void>')).toBe('unsupported');
        expect(ComponentTypeToValueType('ColumnDef')).toBe('unsupported');
        expect(ComponentTypeToValueType('null | undefined')).toBe('unsupported');
        expect(ComponentTypeToValueType('string | number')).toBe('unsupported');
    });

    it('keeps valid TSX component props mappable in ComponentPartInterface and MappingProblem', () => {
        const iface = ComponentPartInterface({
            properties: [
                { name: 'size', type: "'sm' | 'md' | 'lg'", description: 'Size', required: true },
                { name: 'maxItems', type: 'number | undefined', description: 'Max', required: false },
                { name: 'asOf', type: 'Date | null', description: 'Date', required: false },
                { name: 'accountId', type: 'UUID', description: 'Account', required: true },
                { name: 'filters', type: 'Record<string, unknown>', description: 'Filters', required: false },
            ],
            events: [],
        });

        expect(iface.Inputs.map(i => [i.Name, i.Type])).toEqual([
            ['size', 'string'],
            ['maxItems', 'number'],
            ['asOf', 'date'],
            ['accountId', 'uuid'],
            ['filters', 'unsupported'],
        ]);

        const dashboardProps = [
            { Name: 'SizeProp', Type: 'string' as const },
            { Name: 'AsOfProp', Type: 'date' as const },
            { Name: 'AccountProp', Type: 'uuid' as const },
        ];
        expect(MappingProblem({ Input: 'size', Property: 'SizeProp' }, iface.Inputs, dashboardProps)).toBeNull();
        expect(MappingProblem({ Input: 'asOf', Property: 'AsOfProp' }, iface.Inputs, dashboardProps)).toBeNull();
        expect(MappingProblem({ Input: 'accountId', Property: 'AccountProp' }, iface.Inputs, dashboardProps)).toBeNull();
        expect(IsTypeCompatible('string', 'string')).toBe(true);
    });
});
