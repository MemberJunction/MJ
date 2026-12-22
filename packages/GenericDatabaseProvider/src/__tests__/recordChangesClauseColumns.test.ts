import { afterEach, describe, it, expect } from 'vitest';
import { EntityInfo, SetSystemUserLookup, UserInfo } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { ClientClauseScreen } from '../clientClauseScreen.js';

/** A test entity; the clauses below read no other entity, so no read permission is consulted. */
function entity(name: string, baseView: string): EntityInfo {
    return new EntityInfo({ Name: name, BaseView: baseView, SchemaName: '__mj' });
}

const USER = new UserInfo(undefined, { ID: 'u-1', Name: 'Test User', Email: 'test@example.com', IsActive: true });
const SYSTEM_USER = new UserInfo(undefined, { ID: 'sys-1', Name: 'System', Email: 'sys@example.com', IsActive: true });
const RECORD_CHANGES = entity('MJ: Record Changes', 'vwRecordChanges');
const ACCOUNTS = entity('Accounts', 'vwAccounts');
const ENTITIES: EntityInfo[] = [RECORD_CHANGES, ACCOUNTS];
const DIALECTS: Array<[string, SQLParserDialect]> = [['SQL Server', new SQLServerDialect()], ['PostgreSQL', new PostgreSQLDialect()]];

function screen(clauses: { ExtraFilter?: string; OrderBy?: string; OverrideExcludeFilter?: string }, dialect: SQLParserDialect, user: UserInfo | undefined, target: EntityInfo | undefined): void {
    ClientClauseScreen.ScreenViewClauses(clauses, ENTITIES, dialect, user, target);
}

describe.each(DIALECTS)('ClientClauseScreen — Record Changes columns (%s)', (_name, dialect) => {
    const FILTERS = [
        "ChangesJSON LIKE '%a%'",
        "fullrecordjson LIKE '%a%'",
        "[FullRecordJSON] LIKE '%a%'",
        `"ChangesDescription" LIKE '%a%'`,
        "rc.FullRecordJSON LIKE '%a%'",
        "LEN(CHANGESJSON) > 10",
        "EntityID = 'e1' AND ChangesDescription IS NOT NULL",
    ];

    it.each(FILTERS)('refuses ExtraFilter and OverrideExcludeFilter %s', (filter) => {
        expect(() => screen({ ExtraFilter: filter }, dialect, USER, RECORD_CHANGES)).toThrow(/Invalid ExtraFilter: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(() => screen({ OverrideExcludeFilter: filter }, dialect, USER, RECORD_CHANGES)).toThrow(/Invalid OverrideExcludeFilter:/);
    });

    it.each(['FullRecordJSON', '[ChangesJSON] DESC', 'ChangedAt DESC, changesdescription', '3 DESC'])('refuses OrderBy %s', (orderBy) => {
        expect(() => screen({ OrderBy: orderBy }, dialect, USER, RECORD_CHANGES)).toThrow(/Invalid OrderBy: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
    });

    it('refuses other clause forms on this entity', () => {
        expect(() => screen({ ExtraFilter: "CAST(vwRecordChanges AS text) LIKE '%a%'" }, dialect, USER, RECORD_CHANGES)).toThrow(/'vwRecordChanges' cannot be used/);
        expect(() => screen({ ExtraFilter: 'CHECKSUM(*) = 1' }, dialect, USER, RECORD_CHANGES)).toThrow(/'\*' cannot be used/);
    });

    it.each([
        `u&"\\0043hangesJSON" LIKE '%a%'`,
        `U&"\\0043hangesJSON" LIKE '%a%'`,
        `u&"!0043hangesJSON" UESCAPE '!' LIKE '%a%'`,
        `EntityID = U&'\\0065'`,
    ])('refuses the escaped form %s', (filter) => {
        expect(() => screen({ ExtraFilter: filter }, dialect, USER, RECORD_CHANGES)).toThrow(/cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(() => screen({ OrderBy: `U&"\\0046ullRecordJSON"` }, dialect, USER, RECORD_CHANGES)).toThrow(/Invalid OrderBy:/);
    });

    it.each(['Changes\u00ADJSON', 'Changes\u200BJSON', 'Changes\u2060JSON', 'Changes\uFEFFJSON', 'Ch\u00E1ngesJSON', 'Cha\u0301ngesJSON'])(
        'refuses a column name with ignorable or accented characters (%#)',
        (name) => {
            expect(() => screen({ ExtraFilter: `[${name}] LIKE '%a%'` }, dialect, USER, RECORD_CHANGES)).toThrow(/cannot be used in a filter or sort/);
        },
    );

    const MORE_SPELLINGS: Array<[string, boolean]> = [
        ['Chan\u0218gesJSON', true],
        ['C\u029CangesJSON', true],
        ['Ful\u30FCRecordJSON', true],
        ['Changes\u{1F600}JSON', false],
    ];
    const MORE_FORMS = MORE_SPELLINGS.flatMap(([name, bare]) => [...(bare ? [name] : []), `[${name}]`, `"${name}"`]);

    it.each(MORE_FORMS)('refuses more spellings of the columns in a filter (%#)', (column) => {
        expect(() => screen({ ExtraFilter: `${column} LIKE '%a%'` }, dialect, USER, RECORD_CHANGES)).toThrow(/Invalid ExtraFilter: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
    });

    it.each(MORE_FORMS)('refuses more spellings of the columns in a sort (%#)', (column) => {
        expect(() => screen({ OrderBy: `${column} DESC` }, dialect, USER, RECORD_CHANGES)).toThrow(/Invalid OrderBy: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
    });

    it('refuses when the caller is unknown', () => {
        expect(() => screen({ ExtraFilter: "ChangesJSON LIKE '%a%'" }, dialect, undefined, RECORD_CHANGES)).toThrow(/cannot be used/);
    });

    it('allows the filters and sorts the change history readers use', () => {
        const readers: Array<{ ExtraFilter?: string; OrderBy?: string }> = [
            { ExtraFilter: "Entity='Accounts' AND RecordID='ID|1'", OrderBy: 'ChangedAt DESC' },
            { ExtraFilter: "EntityID = 'e1' AND RecordID = 'ID|1'", OrderBy: 'ChangedAt DESC' },
            { ExtraFilter: "EntityID='e1' AND Type='Delete'", OrderBy: 'ChangedAt DESC' },
            { ExtraFilter: "ID = 'c1'" },
            { ExtraFilter: "EntityID = 'e1' AND RecordID IN ('ID|1', 'ID|2')", OrderBy: 'RecordID, ChangedAt DESC' },
            { ExtraFilter: "EntityID = 'e1' AND RecordID = 'ID|1' AND Type IN ('Update', 'Create')", OrderBy: 'ChangedAt DESC' },
            { ExtraFilter: "Entity IN ('Accounts') AND ChangedAt >= '2026-01-01T00:00:00.000Z' AND RecordID = 'ID|1'", OrderBy: 'ChangedAt DESC' },
            { ExtraFilter: "EntityID='e1'", OrderBy: 'ID' },
            { ExtraFilter: "Type = 'ChangesJSON'" },
            { ExtraFilter: "Entity = 'Caf\u00E9 \u{1F600}' AND RecordID = 'ID|1'", OrderBy: 'ChangedAt DESC' },
        ];
        for (const clauses of readers) {
            expect(() => screen(clauses, dialect, USER, RECORD_CHANGES)).not.toThrow();
        }
    });

    afterEach(() => SetSystemUserLookup(null));

    it('exempts the system user', () => {
        SetSystemUserLookup(() => SYSTEM_USER);
        expect(() => screen({ ExtraFilter: "ChangesJSON LIKE '%a%'", OrderBy: 'FullRecordJSON' }, dialect, SYSTEM_USER, RECORD_CHANGES)).not.toThrow();
    });

    it('leaves other entities alone', () => {
        expect(() => screen({ ExtraFilter: "ChangesDescription LIKE '%a%'", OrderBy: 'ChangesJSON, 2' }, dialect, USER, ACCOUNTS)).not.toThrow();
    });
});
