import { describe, it, expect } from 'vitest';
import { EntityFieldInfo } from '@memberjunction/core';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

/** Exposes the protected per-field predicate builder. */
class Probe extends PostgreSQLDataProvider {
    public Predicate(field: EntityFieldInfo, escapedTerm: string, rawSafeTerm: string): string {
        return this.buildPerFieldSearchPredicate(field, escapedTerm, rawSafeTerm);
    }
}

const textField = (predicate: string): EntityFieldInfo =>
    new EntityFieldInfo({ Name: 'Name', Type: 'nvarchar', Length: 200, UserSearchParamFormatAPI: null, UserSearchPredicateAPI: predicate });

describe('PostgreSQL user search predicates', () => {
    const probe = new Probe();

    it.each([
        ['Contains', " ILIKE '%acme%'"],
        ['BeginsWith', " ILIKE 'acme%'"],
        ['EndsWith', " ILIKE '%acme'"],
        ['Exact', " ILIKE 'acme'"],
    ])('%s matches case-insensitively, as SQL Server does', (predicate, expected) => {
        expect(probe.Predicate(textField(predicate), 'acme', 'acme')).toBe(expected);
    });

    describe('text of no recorded length', () => {
        const source = { Entity: 'Accounts', Field: 'Name' };
        const unbounded = (type: string, configuration: string | null): string =>
            probe.Predicate(new EntityFieldInfo({ Name: 'RecordName', Type: type, Length: -1, Configuration: configuration }), 'acme', 'acme');

        it('searches a declared column, whose expression returns text', () => {
            const record = JSON.stringify({ DeclaredColumn: { Declaration: { FieldName: 'RecordName' }, Sources: [source] } });
            expect(unbounded('nvarchar', record)).toBe(" ILIKE '%acme%'");
        });

        it('searches a foreign-key name that copies one', () => {
            expect(unbounded('nvarchar', JSON.stringify({ DeclaredColumn: { Sources: [source] } }))).toBe(" ILIKE '%acme%'");
        });

        it.each([
            ['an ordinary column', 'nvarchar', null],
            ['a column whose record cannot be read', 'nvarchar', '{"DeclaredColumn":{}}'],
            ['a declared column that holds no text', 'int', JSON.stringify({ DeclaredColumn: { Sources: [source] } })],
        ])('does not search %s', (_label, type, configuration) => {
            expect(unbounded(type, configuration)).toBe('');
        });
    });
});
