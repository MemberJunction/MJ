/**
 * Tests for GenericDatabaseProvider.createViewUserSearchSQL — the single function
 * that builds the WHERE-clause fragment for RunView's UserSearchString feature.
 *
 * Coverage:
 *   - Predicate honors UserSearchPredicateAPI (Exact / BeginsWith / EndsWith / Contains)
 *   - Default (null/undefined predicate) falls back to Contains
 *   - UserSearchParamFormatAPI overrides the predicate path
 *   - LIKE metacharacters (%, _, [, ], \) are escaped with ESCAPE '\'
 *   - Single-quote escaping is preserved on Exact (which doesn't use LIKE escaping)
 *   - SQL keywords in the search text are ordinary literal content, never a refusal (#4392)
 *   - Non-text fields are skipped
 *   - Unbounded text fields (nvarchar(MAX)) are skipped on non-FTX entities
 *   - Multiple eligible fields produce an OR'd predicate wrapped in parentheses
 *   - FTX path is unchanged when entity.FullTextSearchEnabled === true
 *   - Empty result when no eligible fields
 */

import { describe, it, expect, vi } from 'vitest';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import {
    SaveSQLResult,
    DeleteSQLResult,
    EntityInfo,
    EntityFieldInfo,
    UserInfo,
    UserInfo,
    ProviderType,
    PotentialDuplicateResponse,
    DatasetResultType,
    DatasetStatusResultType,
    ILocalStorageProvider,
    IMetadataProvider,
} from '@memberjunction/core';
import type { RunQueryResult } from '@memberjunction/core';
import { CompositeKey } from '@memberjunction/core';
import { RecordMergeResult } from '@memberjunction/core';
import { TransactionGroupBase } from '@memberjunction/core';
import { QueryExecutionSpec } from '@memberjunction/core';

vi.mock('sql-formatter', () => ({
    format: (sql: string) => sql,
}));

vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return {
                Config: vi.fn(),
                Encrypt: vi.fn(),
                IsEncrypted: vi.fn().mockReturnValue(false),
                GetKeyByID: vi.fn().mockReturnValue({ Marker: '$ENC$' }),
            };
        },
    },
}));

// ---------------------------------------------------------------------------
// Minimal concrete subclass that exposes the protected method we want to test.
// Patterned after FieldSelectionTestProvider in runViewFieldSelection.test.ts.
// ---------------------------------------------------------------------------
class SearchSQLTestProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    public buildSQL(entityInfo: EntityInfo, userSearchString: string, contextUser?: UserInfo): string {
        return this.createViewUserSearchSQL(entityInfo, userSearchString, contextUser);
    }

    // --- Abstract-member implementations (just enough to satisfy the type system) ---
    protected get UUIDFunctionPattern(): RegExp { return SearchSQLTestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return SearchSQLTestProvider._defaultPattern; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }

    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    protected get AllowRefresh(): boolean { return false; }
    public get ProviderType(): ProviderType { return 'Database'; }
    public get DatabaseConnection(): object { return {}; }
    public async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
    protected async InternalGetEntityRecordName(): Promise<string> { return ''; }
    protected async InternalGetEntityRecordNames(): Promise<{ EntityID: string; PrimaryKey: CompositeKey; RecordName: string }[]> { return []; }
    public async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
    public async SetRecordFavoriteStatus(): Promise<void> {}
    protected async InternalRunQuery(): Promise<RunQueryResult> { return { Success: true, Results: [] }; }
    protected async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec, _user?: UserInfo): Promise<RunQueryResult> {
        throw new Error('Not supported');
    }
    protected async GetCurrentUser(): Promise<UserInfo> { return new UserInfo(null as unknown as IMetadataProvider, {}); }
    public async GetRecordDependencies(): Promise<{ EntityName: string; RelatedEntityName: string; FieldName: string; PrimaryKey: CompositeKey; }[]> { return []; }
    public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        return { EntityName: '', PrimaryKey: new CompositeKey(), DuplicateRunDetailMatchRecords: [] } as unknown as PotentialDuplicateResponse;
    }
    public async MergeRecords(): Promise<RecordMergeResult> {
        return { Success: false, OverallStatus: 'Error', RecordMergeLogID: '', RecordStatus: [], Request: {} as unknown as RecordMergeResult['Request'], KeyValueOfSurvivingRecord: new CompositeKey() } as unknown as RecordMergeResult;
    }
    public async GetDatasetByName(): Promise<DatasetResultType> {
        return { Success: false, Status: 'Error', Results: [], LatestUpdateDate: new Date(), EntityUpdateDates: [] } as unknown as DatasetResultType;
    }
    public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        return { Success: false, Status: 'Error', LatestUpdateDate: new Date(), EntityUpdateDates: [] } as unknown as DatasetStatusResultType;
    }
    public get InstanceConnectionString(): string { return 'search-sql-test'; }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { return {} as TransactionGroupBase; }
    public get LocalStorageProvider(): ILocalStorageProvider {
        return {
            GetItem: async () => null,
            SetItem: async () => {},
            Remove: async () => {},
        };
    }
}

// ---------------------------------------------------------------------------
// EntityInfo / EntityFieldInfo factories. We only set the fields the SUT reads
// to keep the fixtures legible — everything else is left at the class default.
// ---------------------------------------------------------------------------

interface FieldOpts {
    name: string;
    type?: string;
    length?: number;
    include?: boolean;
    predicate?: string | null | undefined;
    paramFormat?: string;
}

function makeField(opts: FieldOpts): EntityFieldInfo {
    const f = new EntityFieldInfo();
    f.Name = opts.name;
    f.Type = opts.type ?? 'nvarchar';
    f.Length = opts.length ?? 200;
    f.IncludeInUserSearchAPI = opts.include ?? true;
    f.UserSearchPredicateAPI = opts.predicate === undefined ? 'Contains' : (opts.predicate as string);
    f.UserSearchParamFormatAPI = opts.paramFormat ?? null;
    return f;
}

/**
 * Builds a real EntityInfo via the prototype — NOT a `{ ... } as unknown as EntityInfo` literal.
 *
 * That distinction is load-bearing now that the SUT reads `entityInfo.HasSearchFields` (a getter
 * on EntityInfo.prototype) rather than scanning `.Fields` inline. A plain object literal has no
 * prototype, so the getter would be `undefined` — falsy — and every entity would silently take the
 * "no search surface" branch, making an assertion about the `(1=0)` fallback pass for the wrong
 * reason. Seeding `_Fields` on a prototype-backed object keeps the getter live. See MJ#4581.
 *
 * `ftxFunction` stays nullable: the cases below deliberately pass `null` and `''` for a
 * FullTextSearchEnabled entity whose search function was never minted, and the body preserves
 * them rather than defaulting them away.
 */
function makeEntity(opts: { ftx?: boolean; ftxFunction?: string | null; pkName?: string; fields: EntityFieldInfo[] }): EntityInfo {
    // EntityInfo has a heavy constructor / initialization path; we build a
    // minimal shape via Object.create + property assignment. The SUT only
    // touches FullTextSearchEnabled, FullTextSearchFunction, SchemaName,
    // FirstPrimaryKey?.Name, and Fields.
    const entity = Object.create(EntityInfo.prototype) as EntityInfo;
    // Both `FirstPrimaryKey` and `Fields` are getters on EntityInfo (Fields → _fields,
    // FirstPrimaryKey → Fields.find(IsPrimaryKey)). We seed the private `_fields` backing
    // store with a synthetic PK plus the test fields, and the getters resolve naturally.
    // IncludeInUserSearchAPI defaults to null (falsy), so the per-field search loop skips the PK.
    const pkField = new EntityFieldInfo();
    pkField.Name = opts.pkName ?? 'ID';
    pkField.IsPrimaryKey = true;
    Object.assign(entity, {
        FullTextSearchEnabled: !!opts.ftx,
        // `in`, not `??` — an explicit null/'' ftxFunction is a real case under test (a
        // FullTextSearchEnabled entity whose search function was never minted), so it must
        // survive as null/'' rather than being defaulted away.
        FullTextSearchFunction: 'ftxFunction' in opts ? opts.ftxFunction : 'fnSearchTest',
        SchemaName: 'crm',
        _fields: [pkField, ...opts.fields],
    });
    return entity;
}

const provider = new SearchSQLTestProvider();

/** Folds the searched column, as the PostgreSQL provider does. */
class LowerColumnSearchProvider extends SearchSQLTestProvider {
    protected override buildUserSearchColumnExpression(field: EntityFieldInfo): string {
        return `LOWER(${this.QuoteIdentifier(field.Name)})`;
    }
}

describe('createViewUserSearchSQL — predicate routing', () => {
    it('Exact emits = N\'term\'', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Code', predicate: 'Exact' })] });
        const sql = provider.buildSQL(e, 'ABC');
        expect(sql).toBe(`(([Code]  = N'ABC'))`);
    });

    it('BeginsWith emits LIKE N\'term%\' with ESCAPE', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'BeginsWith' })] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'foo%' ESCAPE '\\'))`);
    });

    it('EndsWith emits LIKE N\'%term\' with ESCAPE', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'EndsWith' })] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'%foo' ESCAPE '\\'))`);
    });

    it('Contains emits LIKE N\'%term%\' with ESCAPE', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'%foo%' ESCAPE '\\'))`);
    });

    it('null predicate defaults to Contains', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: null })] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'%foo%' ESCAPE '\\'))`);
    });

    it('Unknown predicate value also defaults to Contains', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Bogus' })] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'%foo%' ESCAPE '\\'))`);
    });
});

describe('createViewUserSearchSQL — escaping', () => {
    it('Single-quote in input is doubled', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const sql = provider.buildSQL(e, "O'Reilly");
        expect(sql).toBe(`(([Name]  LIKE N'%O''Reilly%' ESCAPE '\\'))`);
    });

    it('LIKE metacharacters %, _, [, ], \\ are escaped on Contains', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const sql = provider.buildSQL(e, '50%_off[2]\\done');
        // Each metacharacter prefixed with \, raw \ becomes \\
        expect(sql).toBe(`(([Name]  LIKE N'%50\\%\\_off\\[2\\]\\\\done%' ESCAPE '\\'))`);
    });

    it('LIKE metacharacters are escaped on BeginsWith too', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'BeginsWith' })] });
        const sql = provider.buildSQL(e, '50%');
        expect(sql).toBe(`(([Name]  LIKE N'50\\%%' ESCAPE '\\'))`);
    });

    it('a phrase in quotes is searched without them, straight or curly', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const expected = `(([Name]  LIKE N'%Steering Review%' ESCAPE '\\'))`;
        expect(provider.buildSQL(e, '"Steering Review"')).toBe(expected);
        expect(provider.buildSQL(e, ' “Steering Review” ')).toBe(expected);
    });

    it('a quote inside the term, or quotes around only whitespace, stay literal', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        expect(provider.buildSQL(e, '6" pipe')).toBe(`(([Name]  LIKE N'%6" pipe%' ESCAPE '\\'))`);
        expect(provider.buildSQL(e, '""')).toBe(`(([Name]  LIKE N'%""%' ESCAPE '\\'))`);
        expect(provider.buildSQL(e, '" "')).toBe(`(([Name]  LIKE N'%" "%' ESCAPE '\\'))`);
    });

    it('a quoted phrase is unquoted for BeginsWith, EndsWith and Exact too, after single quotes are doubled', () => {
        const field = (predicate: string) => makeEntity({ fields: [makeField({ name: 'Name', predicate })] });
        expect(provider.buildSQL(field('BeginsWith'), '"Steering"')).toBe(`(([Name]  LIKE N'Steering%' ESCAPE '\\'))`);
        expect(provider.buildSQL(field('EndsWith'), '"Review"')).toBe(`(([Name]  LIKE N'%Review' ESCAPE '\\'))`);
        expect(provider.buildSQL(field('Exact'), '"ABC-123"')).toBe(`(([Name]  = N'ABC-123'))`);
        expect(provider.buildSQL(field('Contains'), '"O\'Brien"')).toBe(`(([Name]  LIKE N'%O''Brien%' ESCAPE '\\'))`);
    });

    it('a custom format gets the term as typed, quotes included', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Code', paramFormat: " = '{0}'" })] });
        expect(provider.buildSQL(e, '"ABC"')).toBe(`(([Code]  = '"ABC"'))`);
    });

    it('Exact does NOT escape LIKE metacharacters (it does not use LIKE)', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Code', predicate: 'Exact' })] });
        const sql = provider.buildSQL(e, '50%');
        expect(sql).toBe(`(([Code]  = N'50%'))`);
    });

    // The left-hand side comes from buildUserSearchColumnExpression, which a case-sensitive
    // platform overrides (PostgreSQL: LOWER("Col")); the predicate loop must use it.
    it('takes the column expression from buildUserSearchColumnExpression', () => {
        const lowered = new LowerColumnSearchProvider();
        const e = makeEntity({ fields: [makeField({ name: 'Name' }), makeField({ name: 'Code', predicate: 'Exact' })] });
        expect(lowered.buildSQL(e, 'acme')).toBe(`((LOWER([Name])  LIKE N'%acme%' ESCAPE '\\') OR (LOWER([Code])  = N'acme'))`);
    });
});

describe('createViewUserSearchSQL — SQL keywords are ordinary search text (#4392)', () => {
    // UserSearchString used to be screened by ValidateUserProvidedSQLClause, a denylist meant for
    // caller-supplied SQL FRAGMENTS. Word-boundary-matched against free search-box text it refused
    // real searches — "Union Pacific", "Update Request", "drop shipment" — and the grid showed a
    // null error message. The screen is gone; these tests pin what replaces it: the term lands
    // INSIDE a quoted literal with every quote doubled, where no keyword it contains can be parsed
    // as SQL. That is the correct protection for a literal, and it never rejects a real search.

    const keywordTerms = [
        'Union Pacific',
        'Update Request',
        'drop shipment',
        'delete',
        'insert',
        'exec',
        'execute',
        'waitfor',
    ];

    it.each(keywordTerms)('%j is emitted as a literal, not refused', (term) => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const sql = provider.buildSQL(e, term);
        // The term appears verbatim inside the LIKE literal (no metacharacters in these terms).
        expect(sql).toBe(`(([Name]  LIKE N'%${term}%' ESCAPE '\\'))`);
    });

    it("xp_ prefixed text searches normally (the _ is LIKE-escaped, as any literal underscore is)", () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const sql = provider.buildSQL(e, 'xp_test');
        expect(sql).toBe(`(([Name]  LIKE N'%xp\\_test%' ESCAPE '\\'))`);
    });

    it('a term carrying a statement terminator stays inside the literal', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const sql = provider.buildSQL(e, "a; DROP TABLE Users--");
        expect(sql).toBe(`(([Name]  LIKE N'%a; DROP TABLE Users--%' ESCAPE '\\'))`);
        // Exactly two unescaped quotes: the literal's own delimiters. Nothing escaped out.
        expect(sql.replace(/''/g, '').match(/'/g)?.length).toBe(4); // 2 for the literal + 2 for ESCAPE '\'
    });

    it("a quote-breaking payload is neutralized by doubling, not by refusal", () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        const sql = provider.buildSQL(e, "x' OR '1'='1");
        expect(sql).toBe(`(([Name]  LIKE N'%x'' OR ''1''=''1%' ESCAPE '\\'))`);
    });
});

describe('createViewUserSearchSQL — UserSearchParamFormatAPI override', () => {
    it('Custom format wins over predicate', () => {
        const e = makeEntity({ fields: [makeField({
            name: 'Phone',
            predicate: 'Exact',
            paramFormat: " LIKE '+1' + REPLACE('{0}', ' ', '')",
        })] });
        const sql = provider.buildSQL(e, '555 1212');
        // {0} is replaced with the single-quote-escaped raw term (no LIKE escaping)
        expect(sql).toBe(`(([Phone]  LIKE '+1' + REPLACE('555 1212', ' ', '')))`);
    });

    it('Custom format wins even on a non-text field that would otherwise be skipped', () => {
        const e = makeEntity({ fields: [makeField({
            name: 'Year',
            type: 'int',
            predicate: 'Contains',
            paramFormat: ' = {0}',
        })] });
        const sql = provider.buildSQL(e, '2026');
        expect(sql).toBe(`(([Year]  = 2026))`);
    });

    /**
     * The search term is end-user input. Substituting it into the `{0}` slot with a
     * string replacement expanded `$$`/`$&`/`` $` ``/`$'` in the term, splicing the
     * format string's own text into the SQL predicate. See issue #3171.
     */
    for (const term of ['a$$b', 'a$&b', 'a$`b', "a$'b", 'a$1b', 'a$b']) {
        it(`Custom format substitutes a term containing ${JSON.stringify(term)} verbatim`, () => {
            const e = makeEntity({ fields: [makeField({
                name: 'Phone',
                predicate: 'Exact',
                paramFormat: " = '{0}'",
            })] });
            const sql = provider.buildSQL(e, term);
            // `'` is SQL-escaped by doubling; `$` must pass through untouched.
            const escaped = term.replace(/'/g, "''");
            expect(sql).toBe(`(([Phone]  = '${escaped}'))`);
        });
    }
});

describe('createViewUserSearchSQL — the custom-format denylist follows field-level security (#4392 + FLS)', () => {
    // The denylist is re-applied only because UserSearchParamFormatAPI may splice the term into
    // SQL unquoted. Field-level security can exclude that very field from the search — and a
    // field that never reaches the SQL cannot carry the term into it. Screening on behalf of an
    // excluded field would refuse ordinary searches ("Union Pacific") for precisely the users
    // with the LEAST access, which is the wrong way round. Participation, not configuration,
    // is what makes the screen necessary.

    /** An entity whose ONLY custom-format field is denied to the caller. */
    function entityWithDeniedCustomFormat(denied: string[]): EntityInfo {
        const e = makeEntity({ fields: [
            makeField({ name: 'Year', type: 'int', predicate: 'Contains', paramFormat: ' = {0}' }),
            makeField({ name: 'Name', predicate: 'Contains' }),
        ] });
        Object.assign(e, {
            EnableFieldLevelSecurity: true,
            GetDeniedReadFields: () => new Set(denied.map(d => d.toLowerCase())),
        });
        return e;
    }

    const someUser = { Email: 'x@y.com' } as unknown as UserInfo;

    it('screens when the custom-format field IS searchable by this user', () => {
        expect(() => provider.buildSQL(entityWithDeniedCustomFormat([]), '2026)) UNION SELECT 1 --', someUser))
            .toThrow(/UserSearchParamFormatAPI/);
    });

    it('does NOT screen when field security excludes the custom-format field', () => {
        // 'Year' is denied, so only the quoted LIKE predicate on 'Name' is built — the term is
        // confined to a literal again and the ordinary-search fix applies.
        const sql = provider.buildSQL(entityWithDeniedCustomFormat(['year']), 'Union Pacific', someUser);
        expect(sql).toBe(`(([Name]  LIKE N'%Union Pacific%' ESCAPE '\\'))`);
        expect(sql).not.toContain('[Year]');
    });

    it('a denied custom-format field also cannot smuggle the term into SQL', () => {
        const sql = provider.buildSQL(entityWithDeniedCustomFormat(['year']), "2026)) UNION SELECT 1 --", someUser);
        // No unquoted splice anywhere: the payload sits inside the LIKE literal on Name.
        expect(sql).not.toContain('[Year]');
        expect(sql).toContain(`LIKE N'%2026)) UNION SELECT 1 --%'`);
    });
});

describe('createViewUserSearchSQL — UserSearchParamFormatAPI still gets the fragment denylist (#4392)', () => {
    // #4392 removed ValidateUserProvidedSQLClause from UserSearchString because the term is
    // normally confined to a string literal. UserSearchParamFormatAPI breaks that premise: the
    // admin-authored format may splice {0} in UNQUOTED (` = {0}` on a numeric field is a
    // supported, tested case just above), and then the term IS SQL. Without the screen,
    // `2026)) UNION SELECT 1,2,3 --` became a UNION injection in the view's WHERE clause.

    const customFormatEntity = () => makeEntity({ fields: [makeField({
        name: 'Year', type: 'int', predicate: 'Contains', paramFormat: ' = {0}',
    })] });

    for (const payload of [
        '2026)) UNION SELECT 1,2,3 --',
        '2026; DROP TABLE Users--',
        '2026) OR 1=1 --',
        "2026 /* comment */",
        '2026; EXEC xp_cmdshell',
    ]) {
        it(`refuses ${JSON.stringify(payload)} when a field splices the term into SQL`, () => {
            expect(() => provider.buildSQL(customFormatEntity(), payload)).toThrow(/UserSearchParamFormatAPI/);
        });
    }

    it('still allows an ordinary term on a custom-format entity', () => {
        expect(provider.buildSQL(customFormatEntity(), '2026')).toBe(`(([Year]  = 2026))`);
    });

    it('says why it refuses a term that cannot be read as complete SQL tokens', () => {
        expect(() => provider.buildSQL(customFormatEntity(), '[2026')).toThrow(/cannot be read as complete SQL tokens/);
    });

    it('a QUOTED custom format keeps working for terms with punctuation', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Phone', predicate: 'Exact', paramFormat: " = '{0}'" })] });
        expect(provider.buildSQL(e, "O'Leary")).toBe(`(([Phone]  = 'O''Leary'))`);
    });

    // The denylist has no keyword to find in these: parentheses and comparison operators alone
    // rewrite the predicate around an unquoted {0}.
    for (const payload of ['2026 OR (1) < (2)', '(2026)', '2026 = 2026', '[Year]', '"Year"']) {
        it(`refuses the structural characters in ${JSON.stringify(payload)} when the format splices the term unquoted`, () => {
            expect(() => provider.buildSQL(customFormatEntity(), payload)).toThrow(/structural SQL characters/);
        });
    }

    // An unquoted term must be a plain number.
    for (const term of ['two words', 'two\twords', 'two\nwords', 'abc', '1+2', '1/2', '1e5', 'a$b', '0x1F', '1.']) {
        it(`refuses the non-number ${JSON.stringify(term)} when the format splices the term unquoted`, () => {
            expect(() => provider.buildSQL(customFormatEntity(), term)).toThrow(/structural SQL characters/);
        });
    }

    it('allows plain numbers on an unquoted format', () => {
        expect(provider.buildSQL(customFormatEntity(), '-2026.5')).toBe(`(([Year]  = -2026.5))`);
    });

    it('allows structural characters when every custom format quotes its slot', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'Phone', predicate: 'Exact', paramFormat: " = '{0}'" }),
            makeField({ name: 'Code', predicate: 'Exact', paramFormat: " LIKE '+1' + REPLACE(N'{0}', ' ', '')" }),
        ] });
        expect(provider.buildSQL(e, '(555) 1212 <ext>')).toBe(
            `(([Phone]  = '(555) 1212 <ext>') OR ([Code]  LIKE '+1' + REPLACE(N'(555) 1212 <ext>', ' ', '')))`,
        );
    });

    it('refuses structural characters when one format quotes its slot and another does not', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'Phone', predicate: 'Exact', paramFormat: " = '{0}'" }),
            makeField({ name: 'Year', type: 'int', predicate: 'Contains', paramFormat: ' = {0}' }),
        ] });
        expect(() => provider.buildSQL(e, '(2026)')).toThrow(/structural SQL characters/);
    });

    it('reads a quote inside a bracketed or double-quoted identifier as part of the name, not as a literal', () => {
        // The apostrophe belongs to the identifier, so {0} is outside any string literal here.
        for (const paramFormat of [" = [Owner's Year] + {0}", ` = "Owner's Year" + {0}`, " = 'x' + {0}"]) {
            const e = makeEntity({ fields: [makeField({ name: 'Year', type: 'int', predicate: 'Contains', paramFormat })] });
            expect(() => provider.buildSQL(e, '(2026)')).toThrow(/structural SQL characters/);
        }
    });

    it('does NOT screen entities without a custom format — that is the #4392 fix', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        // "union"/"drop"/";" are ordinary words here; the term lands inside a literal.
        expect(() => provider.buildSQL(e, 'Union Pacific')).not.toThrow();
        expect(() => provider.buildSQL(e, 'drop shipment')).not.toThrow();
        expect(() => provider.buildSQL(e, 'a; b')).not.toThrow();
    });
});

describe('createViewUserSearchSQL — type guards', () => {
    it('Non-text fields (int, uniqueidentifier, etc.) are skipped', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'ID', type: 'uniqueidentifier', predicate: 'Contains' }),
            makeField({ name: 'YearAge', type: 'int', predicate: 'Contains' }),
            makeField({ name: 'Name', predicate: 'Contains' }),
        ] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'%foo%' ESCAPE '\\'))`);
    });

    it('Unbounded text fields are skipped on non-FTX entity', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'Description', type: 'nvarchar', length: -1, predicate: 'Contains' }),
            makeField({ name: 'Notes', type: 'ntext', predicate: 'Contains' }),
            makeField({ name: 'Body', type: 'text', predicate: 'Contains' }),
            makeField({ name: 'Name', predicate: 'Contains' }),
        ] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'%foo%' ESCAPE '\\'))`);
    });

    it('Returns (1=0) when no field is eligible', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'ID', type: 'uniqueidentifier', predicate: 'Contains' }),
            makeField({ name: 'Year', type: 'int', predicate: 'Contains' }),
        ] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe('(1=0)');
    });

    it('IncludeInUserSearchAPI=false is skipped even on a text field', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'Hidden', predicate: 'Contains', include: false }),
            makeField({ name: 'Name', predicate: 'Contains' }),
        ] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(`(([Name]  LIKE N'%foo%' ESCAPE '\\'))`);
    });
});

describe('createViewUserSearchSQL — multiple fields', () => {
    it('OR-joins eligible fields and wraps in outer parentheses', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'FirstName', predicate: 'Contains' }),
            makeField({ name: 'LastName', predicate: 'Contains' }),
            makeField({ name: 'Email', predicate: 'BeginsWith' }),
        ] });
        const sql = provider.buildSQL(e, 'foo');
        expect(sql).toBe(
            `(([FirstName]  LIKE N'%foo%' ESCAPE '\\') OR ` +
            `([LastName]  LIKE N'%foo%' ESCAPE '\\') OR ` +
            `([Email]  LIKE N'foo%' ESCAPE '\\'))`
        );
    });
});

describe('createViewUserSearchSQL — FTX operator detection is word-boundary, not substring (#4392)', () => {
    // As SUBSTRINGS, `OR` matches "C-OR-PORATE" and `AND` matches "ST-AND-ARD", so ordinary
    // two-word searches were emitted as `Corporate%Office`. `%` is not a full-text operator —
    // that is a syntax error, not a search. Only a standalone AND/OR/NOT is an operator.
    const ftsEntity = () => makeEntity({ ftx: true, ftxFunction: 'fnSearchAccount', fields: [] });

    for (const [term, expected] of [
        ['Corporate Office', 'Corporate AND Office'],   // "cORporate" — was Corporate%Office
        ['Standard Rate', 'Standard AND Rate'],         // "stANDard"  — was Standard%Rate
        ['North America', 'North AND America'],         // "nORth"     — was North%America
        ['Marcus Chen', 'Marcus AND Chen'],             // no operator substring — already worked
    ] as [string, string][]) {
        it(`${JSON.stringify(term)} becomes ${JSON.stringify(expected)}`, () => {
            expect(provider.buildSQL(ftsEntity(), term)).toBe(
                `[ID] IN (SELECT [ID] FROM [crm].[fnSearchAccount]('${expected}'))`,
            );
        });
    }

    it('a STANDALONE operator is still honored as a boolean expression', () => {
        const sql = provider.buildSQL(ftsEntity(), 'foo AND bar');
        expect(sql).toContain(' AND ');
        expect(sql).not.toContain('%');
    });
});

describe('createViewUserSearchSQL — FTX path is unchanged', () => {
    it('FTX-enabled entity routes through fnSearch<Entity> with single-word term', () => {
        const e = makeEntity({ ftx: true, ftxFunction: 'fnSearchAccount', fields: [
            makeField({ name: 'Name', predicate: 'Contains' }),
        ] });
        const sql = provider.buildSQL(e, 'inc');
        expect(sql).toBe(`[ID] IN (SELECT [ID] FROM [crm].[fnSearchAccount]('inc'))`);
    });

    it('FTX-enabled entity keeps a quoted phrase quoted (phrase search)', () => {
        const e = makeEntity({ ftx: true, ftxFunction: 'fnSearchAccount', fields: [] });
        const sql = provider.buildSQL(e, '"steering review"');
        expect(sql).toBe(`[ID] IN (SELECT [ID] FROM [crm].[fnSearchAccount]('"steering review"'))`);
    });

    it('FTX-enabled entity preserves explicit boolean operators in input', () => {
        const e = makeEntity({ ftx: true, ftxFunction: 'fnSearchAccount', fields: [] });
        const sql = provider.buildSQL(e, 'foo AND bar');
        expect(sql).toContain('fnSearchAccount');
        expect(sql).toContain(' AND ');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// FullTextSearchEnabled with no FullTextSearchFunction
//
// The two columns are independent: the flag can be set by hand or by a metadata sync before
// CodeGen has minted the function. Taking the FTX branch on the flag alone emitted
// `... IN (SELECT [ID] FROM [crm].[]('term'))` — a syntax error on EVERY user search of such
// an entity, with no fallback. A blank name must fall through to the per-field LIKE path,
// which needs no database object.
// ═══════════════════════════════════════════════════════════════════════════

describe('createViewUserSearchSQL — FTX requires a function NAME, not just the flag', () => {
    const searchableField = () => makeField({ name: 'Name', predicate: 'Contains' });
    // Byte-identical to what a NON-FTX entity with the same one field produces (asserted first),
    // so these prove the fall-through reaches the ordinary per-field path, not a variant of it.
    const likePathSQL = `(([Name]  LIKE N'%inc%' ESCAPE '\\'))`;

    it('produces the SAME SQL a non-FTX entity produces (the baseline for the three cases below)', () => {
        const e = makeEntity({ fields: [searchableField()] });
        expect(provider.buildSQL(e, 'inc')).toBe(likePathSQL);
    });

    it('falls through to the per-field LIKE path when FullTextSearchFunction is null', () => {
        const e = makeEntity({ ftx: true, ftxFunction: null, fields: [searchableField()] });
        expect(provider.buildSQL(e, 'inc')).toBe(likePathSQL);
    });

    it('falls through to the per-field LIKE path when FullTextSearchFunction is an empty string', () => {
        const e = makeEntity({ ftx: true, ftxFunction: '', fields: [searchableField()] });
        expect(provider.buildSQL(e, 'inc')).toBe(likePathSQL);
    });

    it('falls through to the per-field LIKE path when FullTextSearchFunction is whitespace only', () => {
        const e = makeEntity({ ftx: true, ftxFunction: '   ', fields: [searchableField()] });
        expect(provider.buildSQL(e, 'inc')).toBe(likePathSQL);
    });

    it('never emits the empty-object-name SQL that PostgreSQL and SQL Server both reject', () => {
        for (const ftxFunction of [null, '', '   ']) {
            const e = makeEntity({ ftx: true, ftxFunction, fields: [searchableField()] });
            const sql = provider.buildSQL(e, 'inc');
            // `[crm].[]` / `"crm".""` — a quoted EMPTY identifier is the syntax error.
            expect(sql).not.toMatch(/\[\s*\]|""/);
            expect(sql).not.toContain('[crm].');
        }
    });
});

describe('createViewUserSearchSQL — the empty-predicate fallback (MJ#4581)', () => {
    // Two different reasons produce an empty per-field predicate, and they do NOT deserve the
    // same answer.
    //
    //   (a) The entity declares NO searchable field at all. The caller asked to filter by a
    //       surface this entity does not have. Nothing was withheld from them, so the term is
    //       ignored and the WHERE clause is left alone — a generic grid keeps showing its rows.
    //       This no-op is also pinned end-to-end by integration check runview-matrix.RVM9.
    //
    //   (b) The entity DOES declare searchable fields, but every one dropped out — denied by
    //       field-level security, or not a sensible text-search target. Returning the whole
    //       table would imply the search ran when it did not, and in the FLS case would hand
    //       back rows the caller tried to narrow by a field they cannot see. So: `(1=0)`.

    const someUser = { Email: 'x@y.com' } as unknown as UserInfo;

    it('(a) an entity with NO searchable field ignores the term entirely', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', include: false })] });
        expect(provider.buildSQL(e, 'zzz-no-such-term-anywhere')).toBe('');
    });

    it('(a) holds even when the entity has several non-searchable fields', () => {
        const e = makeEntity({ fields: [
            makeField({ name: 'Name', include: false }),
            makeField({ name: 'Code', include: false }),
            makeField({ name: 'Year', type: 'int', include: false }),
        ] });
        expect(provider.buildSQL(e, 'anything')).toBe('');
    });

    it('(b) a searchable field denied by field-level security yields (1=0), not the whole table', () => {
        const e = makeEntity({ fields: [makeField({ name: 'Name', predicate: 'Contains' })] });
        Object.assign(e, {
            EnableFieldLevelSecurity: true,
            GetDeniedReadFields: () => new Set(['name']),
        });
        expect(provider.buildSQL(e, 'Union Pacific', someUser)).toBe('(1=0)');
    });

    it('(b) a searchable field that is not a sensible text target also yields (1=0)', () => {
        // Declared searchable, but an int with no UserSearchParamFormatAPI builds no predicate.
        const e = makeEntity({ fields: [makeField({ name: 'Year', type: 'int', paramFormat: null })] });
        expect(provider.buildSQL(e, 'Union Pacific')).toBe('(1=0)');
    });

    it('an empty term never reaches (1=0) — the fallback is gated on a non-blank term', () => {
        // createViewUserSearchSQL is not the empty-term guard; its caller is
        // (`if (params.UserSearchString && params.UserSearchString.length > 0)`), so a
        // searchable entity handed '' still builds a match-everything LIKE here. What matters
        // for this fallback is only that a blank term can never SYNTHESISE (1=0) out of nothing.
        const notSearchable = makeEntity({ fields: [makeField({ name: 'Name', include: false })] });
        expect(provider.buildSQL(notSearchable, '')).toBe('');
        expect(provider.buildSQL(notSearchable, '   ')).toBe('');

        const searchable = makeEntity({ fields: [makeField({ name: 'Name' })] });
        expect(provider.buildSQL(searchable, '   ')).not.toBe('(1=0)');
    });
});
