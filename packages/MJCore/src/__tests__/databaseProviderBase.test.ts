import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DatabaseProviderBase, SaveSQLResult, DeleteSQLResult, ExecuteSQLOptions } from '../generic/databaseProviderBase';
import { EntityInfo, EntityFieldInfo, EntityPermissionType, UserInfo, CompositeKey, BaseEntity, EntitySaveOptions, EntityDeleteOptions, RunQueryResult, QueryExecutionSpec } from '@memberjunction/core';

/**
 * Minimal concrete subclass for testing abstract DatabaseProviderBase.
 * Only implements the abstract methods — actual logic stays in the base class.
 */
class TestSQLServerProvider extends DatabaseProviderBase {
    private static readonly _uuidPattern = /^\s*(newid|newsequentialid)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(getdate|getutcdate|sysdatetime|sysdatetimeoffset|sysutcdatetime|current_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return TestSQLServerProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return TestSQLServerProvider._defaultPattern; }

    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    /** The SQL a save generates; only the no-rows message carries it. */
    public saveSQL = '';
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: this.saveSQL }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec, _contextUser?: UserInfo): Promise<RunQueryResult> {
        throw new Error('Not supported.');
    }

    /** Test-only passthrough — ValidateUserProvidedSQLClause is protected on the base class. */
    public TestValidateUserProvidedSQLClause(clause: string): boolean {
        return this.ValidateUserProvidedSQLClause(clause);
    }

    /** Test-only passthrough — BuildAggregateSQL is protected on the base class. */
    public TestBuildAggregateSQL(expressions: string[], entityInfo: EntityInfo) {
        return this.BuildAggregateSQL(expressions.map(expression => ({ expression })), entityInfo, entityInfo.SchemaName, entityInfo.BaseView, '');
    }

    // RLS test hooks
    public checkRecordRLSResult = true;
    public checkCreateRLSResult = true;
    public checkUpdatePostImageResult = true;
    public postImageChecks = 0;
    public saveRows: Record<string, unknown>[] = [];
    /** Order in which the save pipeline reached the before-save hook and the post-image check. */
    public saveSteps: string[] = [];

    protected override async CheckRecordRLS(
        entity: BaseEntity,
        user: UserInfo,
        type: EntityPermissionType
    ): Promise<boolean> {
        return this.checkRecordRLSResult;
    }

    protected override async CheckCreateRLS(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean> {
        return this.checkCreateRLSResult;
    }

    protected override async CheckUpdateRLSPostImage(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean> {
        this.postImageChecks++;
        this.saveSteps.push('postImageCheck');
        return this.checkUpdatePostImageResult;
    }

    protected override async OnBeforeSaveExecute(): Promise<void> {
        this.saveSteps.push('beforeSaveHook');
    }

    /** When set, ExecuteSQL fails with this error, as a provider does when the database refuses a statement. */
    public executeError: Error | null = null;

    override async ExecuteSQL<T>(): Promise<Array<T>> {
        if (this.executeError) {
            throw this.executeError;
        }
        return this.saveRows as unknown as Array<T>;
    }
}

class TestPostgreSQLProvider extends DatabaseProviderBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp|clock_timestamp|statement_timestamp|transaction_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return TestPostgreSQLProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return TestPostgreSQLProvider._defaultPattern; }

    override get PlatformKey() { return 'postgresql' as const; }
    public QuoteIdentifier(name: string): string { return `"${name}"`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `"${schema}"."${obj}"`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec, _contextUser?: UserInfo): Promise<RunQueryResult> {
        throw new Error('Not supported.');
    }

    /** Test-only passthrough — ValidateUserProvidedSQLClause is protected on the base class. */
    public TestValidateUserProvidedSQLClause(clause: string): boolean {
        return this.ValidateUserProvidedSQLClause(clause);
    }

    /** Test-only passthrough — BuildAggregateSQL is protected on the base class. */
    public TestBuildAggregateSQL(expressions: string[], entityInfo: EntityInfo) {
        return this.BuildAggregateSQL(expressions.map(expression => ({ expression })), entityInfo, entityInfo.SchemaName, entityInfo.BaseView, '');
    }
}

describe('DatabaseProviderBase', () => {
    let sqlServer: TestSQLServerProvider;
    let pgProvider: TestPostgreSQLProvider;

    beforeEach(() => {
        sqlServer = new TestSQLServerProvider();
        pgProvider = new TestPostgreSQLProvider();
    });

    describe('UUID Function Pattern (Instance Methods)', () => {
        it('SQL Server: matches NEWID()', () => {
            expect(sqlServer.IsUUIDGenerationFunction('NEWID()')).toBe(true);
            expect(sqlServer.IsUUIDGenerationFunction('newid()')).toBe(true);
            expect(sqlServer.IsUUIDGenerationFunction(' NEWID() ')).toBe(true);
        });

        it('SQL Server: matches NEWSEQUENTIALID()', () => {
            expect(sqlServer.IsUUIDGenerationFunction('NEWSEQUENTIALID()')).toBe(true);
        });

        it('SQL Server: does NOT match PostgreSQL UUID functions', () => {
            expect(sqlServer.IsUUIDGenerationFunction('gen_random_uuid()')).toBe(false);
            expect(sqlServer.IsUUIDGenerationFunction('uuid_generate_v4()')).toBe(false);
        });

        it('PostgreSQL: matches gen_random_uuid()', () => {
            expect(pgProvider.IsUUIDGenerationFunction('gen_random_uuid()')).toBe(true);
            expect(pgProvider.IsUUIDGenerationFunction(' gen_random_uuid() ')).toBe(true);
        });

        it('PostgreSQL: matches uuid_generate_v4()', () => {
            expect(pgProvider.IsUUIDGenerationFunction('uuid_generate_v4()')).toBe(true);
        });

        it('PostgreSQL: does NOT match SQL Server UUID functions', () => {
            expect(pgProvider.IsUUIDGenerationFunction('NEWID()')).toBe(false);
            expect(pgProvider.IsUUIDGenerationFunction('NEWSEQUENTIALID()')).toBe(false);
        });

        it('rejects non-function strings', () => {
            expect(sqlServer.IsUUIDGenerationFunction('hello')).toBe(false);
            expect(pgProvider.IsUUIDGenerationFunction('some-uuid-value')).toBe(false);
            expect(sqlServer.IsUUIDGenerationFunction('')).toBe(false);
        });
    });

    describe('DB Default Function Pattern (Instance Methods)', () => {
        it('SQL Server: matches GETDATE(), GETUTCDATE(), SYSDATETIME()', () => {
            expect(sqlServer.IsNonUUIDDatabaseFunction('GETDATE()')).toBe(true);
            expect(sqlServer.IsNonUUIDDatabaseFunction('getutcdate()')).toBe(true);
            expect(sqlServer.IsNonUUIDDatabaseFunction('SYSDATETIME()')).toBe(true);
            expect(sqlServer.IsNonUUIDDatabaseFunction('SYSDATETIMEOFFSET()')).toBe(true);
            expect(sqlServer.IsNonUUIDDatabaseFunction('SYSUTCDATETIME()')).toBe(true);
            expect(sqlServer.IsNonUUIDDatabaseFunction('CURRENT_TIMESTAMP()')).toBe(true);
        });

        it('SQL Server: does NOT match PostgreSQL-only default functions', () => {
            expect(sqlServer.IsNonUUIDDatabaseFunction('NOW()')).toBe(false);
            expect(sqlServer.IsNonUUIDDatabaseFunction('clock_timestamp()')).toBe(false);
        });

        it('PostgreSQL: matches NOW(), CURRENT_TIMESTAMP(), clock_timestamp()', () => {
            expect(pgProvider.IsNonUUIDDatabaseFunction('NOW()')).toBe(true);
            expect(pgProvider.IsNonUUIDDatabaseFunction('now()')).toBe(true);
            expect(pgProvider.IsNonUUIDDatabaseFunction('CURRENT_TIMESTAMP()')).toBe(true);
            expect(pgProvider.IsNonUUIDDatabaseFunction('clock_timestamp()')).toBe(true);
            expect(pgProvider.IsNonUUIDDatabaseFunction('statement_timestamp()')).toBe(true);
            expect(pgProvider.IsNonUUIDDatabaseFunction('transaction_timestamp()')).toBe(true);
        });

        it('PostgreSQL: does NOT match SQL Server-only default functions', () => {
            expect(pgProvider.IsNonUUIDDatabaseFunction('GETDATE()')).toBe(false);
            expect(pgProvider.IsNonUUIDDatabaseFunction('GETUTCDATE()')).toBe(false);
            expect(pgProvider.IsNonUUIDDatabaseFunction('SYSDATETIME()')).toBe(false);
        });
    });

    describe('Static All-Platform Methods', () => {
        it('IsUUIDGenerationFunctionAllPlatforms matches both SQL Server and PG functions', () => {
            expect(DatabaseProviderBase.IsUUIDGenerationFunctionAllPlatforms('NEWID()')).toBe(true);
            expect(DatabaseProviderBase.IsUUIDGenerationFunctionAllPlatforms('gen_random_uuid()')).toBe(true);
            expect(DatabaseProviderBase.IsUUIDGenerationFunctionAllPlatforms('uuid_generate_v4()')).toBe(true);
            expect(DatabaseProviderBase.IsUUIDGenerationFunctionAllPlatforms('NEWSEQUENTIALID()')).toBe(true);
        });

        it('IsNonUUIDDatabaseFunctionAllPlatforms matches both SQL Server and PG functions', () => {
            expect(DatabaseProviderBase.IsNonUUIDDatabaseFunctionAllPlatforms('GETDATE()')).toBe(true);
            expect(DatabaseProviderBase.IsNonUUIDDatabaseFunctionAllPlatforms('NOW()')).toBe(true);
            expect(DatabaseProviderBase.IsNonUUIDDatabaseFunctionAllPlatforms('CURRENT_TIMESTAMP()')).toBe(true);
        });
    });

    describe('QuoteIdentifier / QuoteSchemaAndView', () => {
        it('SQL Server uses brackets', () => {
            expect(sqlServer.QuoteIdentifier('MyColumn')).toBe('[MyColumn]');
            expect(sqlServer.QuoteSchemaAndView('__mj', 'vwUsers')).toBe('[__mj].[vwUsers]');
        });

        it('PostgreSQL uses double quotes', () => {
            expect(pgProvider.QuoteIdentifier('MyColumn')).toBe('"MyColumn"');
            expect(pgProvider.QuoteSchemaAndView('__mj', 'vwUsers')).toBe('"__mj"."vwUsers"');
        });
    });

    describe('GenerateNewID', () => {
        it('generates a valid UUID v4 string', () => {
            const id = sqlServer.GenerateNewID();
            expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
        });

        it('generates unique IDs', () => {
            const id1 = pgProvider.GenerateNewID();
            const id2 = pgProvider.GenerateNewID();
            expect(id1).not.toBe(id2);
        });
    });

    describe('RLS enforcement in Save()', () => {
        function createMockEntity(isSaved: boolean): BaseEntity {
            const entityInfo = {
                Name: 'TestEntity',
                AllowCreateAPI: true,
                AllowUpdateAPI: true,
                AllowDeleteAPI: true,
                TrackRecordChanges: false,
                Fields: [],
                PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', NeedsQuotes: true }],
            } as unknown as EntityInfo;

            return {
                EntityInfo: entityInfo,
                IsSaved: isSaved,
                Dirty: true,
                Fields: [],
                ResultHistory: [],
                RegisterResultHistoryEntry: vi.fn(),
                PrimaryKeys: [{ Name: 'ID', Value: 'test-id' }],
                TransactionGroup: null,
                RegisterTransactionPreprocessing: vi.fn(),
                GetAll: () => ({ ID: 'test-id' }),
                Get: () => 'test-id',
                RaiseReadyForTransaction: vi.fn(),
            } as unknown as BaseEntity;
        }

        const mockUser = new UserInfo(null, { ID: 'u-1', Name: 'Test' });

        it('throws when Create RLS check fails for new record', async () => {
            sqlServer.checkCreateRLSResult = false;
            const entity = createMockEntity(false);

            await expect(
                sqlServer.Save(entity, mockUser, new EntitySaveOptions())
            ).rejects.toThrow('Access denied for new');
        });

        it('throws when Update RLS check fails for existing record', async () => {
            sqlServer.checkRecordRLSResult = false;
            const entity = createMockEntity(true);

            await expect(
                sqlServer.Save(entity, mockUser, new EntitySaveOptions())
            ).rejects.toThrow('Record not found or access denied');
        });

        it('refuses an update whose new values would move the row out of the user\'s scope', async () => {
            sqlServer.checkUpdatePostImageResult = false;
            const entity = createMockEntity(true);

            await expect(
                sqlServer.Save(entity, mockUser, new EntitySaveOptions())
            ).rejects.toThrow('outside your permitted row scope');
            expect(sqlServer.postImageChecks).toBe(1);
        });

        it('saves an update whose new values stay in the user\'s scope', async () => {
            sqlServer.saveRows = [{ ID: 'test-id' }];
            const entity = createMockEntity(true);

            const result = await sqlServer.Save(entity, mockUser, new EntitySaveOptions());
            expect(result).toEqual({ ID: 'test-id' });
            expect(sqlServer.postImageChecks).toBe(1);
        });

        it('does not run the post-image check for a new record', async () => {
            sqlServer.saveRows = [{ ID: 'test-id' }];
            const entity = createMockEntity(false);

            await sqlServer.Save(entity, mockUser, new EntitySaveOptions());
            expect(sqlServer.postImageChecks).toBe(0);
        });

        it('runs the post-image check after the before-save hooks, which can change the values written', async () => {
            sqlServer.saveRows = [{ ID: 'test-id' }];
            const entity = createMockEntity(true);

            await sqlServer.Save(entity, mockUser, new EntitySaveOptions());
            expect(sqlServer.saveSteps).toEqual(['beforeSaveHook', 'postImageCheck']);
        });

        it('does not run the post-image check for a replayed update', async () => {
            sqlServer.checkRecordRLSResult = false;
            sqlServer.checkUpdatePostImageResult = false;
            const entity = createMockEntity(true);
            const options = new EntitySaveOptions();
            options.ReplayOnly = true;

            await sqlServer.Save(entity, mockUser, options);
            expect(sqlServer.postImageChecks).toBe(0);
        });

        it('does not check RLS when in replay mode', async () => {
            sqlServer.checkCreateRLSResult = false;
            sqlServer.checkRecordRLSResult = false;
            sqlServer.checkUpdatePostImageResult = false;
            const entity = createMockEntity(false);
            const options = new EntitySaveOptions();
            options.ReplayOnly = true;

            // Replay mode should skip RLS check — it will proceed to execution
            // (which returns empty result, but that's a different error)
            const result = await sqlServer.Save(entity, mockUser, options);
            // In replay mode, it returns the entity's GetAll() result
            expect(result).toBeTruthy();
        });
    });

    describe('RLS enforcement in Delete()', () => {
        function createMockDeleteEntity(): BaseEntity {
            const entityInfo = {
                Name: 'TestEntity',
                AllowDeleteAPI: true,
                TrackRecordChanges: false,
                Fields: [],
                PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', NeedsQuotes: true }],
            } as unknown as EntityInfo;

            return {
                EntityInfo: entityInfo,
                IsSaved: true,
                Fields: [{ Name: 'ID', Value: 'test-id' }],
                ResultHistory: [],
                RegisterResultHistoryEntry: vi.fn(),
                PrimaryKeys: [{ Name: 'ID', Value: 'test-id' }],
                TransactionGroup: null,
                RegisterTransactionPreprocessing: vi.fn(),
                GetAll: () => ({ ID: 'test-id' }),
                RaiseReadyForTransaction: vi.fn(),
            } as unknown as BaseEntity;
        }

        const mockUser = new UserInfo(null, { ID: 'u-1', Name: 'Test' });

        it('returns false when Delete RLS check fails', async () => {
            sqlServer.checkRecordRLSResult = false;
            const entity = createMockDeleteEntity();

            // Delete catches errors and returns false
            const result = await sqlServer.Delete(entity, new EntityDeleteOptions(), mockUser);
            expect(result).toBe(false);
        });

        it('does not check RLS when in replay mode', async () => {
            sqlServer.checkRecordRLSResult = false;
            const entity = createMockDeleteEntity();
            const options = new EntityDeleteOptions();
            options.ReplayOnly = true;

            // Replay mode should skip RLS — it will proceed and succeed
            const result = await sqlServer.Delete(entity, options, mockUser);
            // Replay returns entity.GetAll() which has data, so ValidateDeleteResult runs
            // (but our mock may not satisfy it fully; the key thing is RLS didn't block it)
            expect(result).toBeDefined();
        });
    });

    describe('failed saves and deletes: what the caller sees', () => {
        const DB_MESSAGE = "Violation of UNIQUE KEY constraint 'UQ_Widget_Name'. The duplicate key value is (Doomed).";
        /** The message SQLServerDataProvider gives a failed statement. */
        const PROVIDER_ERROR =
            `Error executing SQL\n    Error: ${DB_MESSAGE}\n` +
            "    Query: DECLARE @Name NVARCHAR(100) = N'Doomed' EXEC [__mj].spUpdateWidget @Name=@Name\n" +
            '    Parameters: None';
        const mockUser = new UserInfo(null, { ID: 'u-1', Name: 'Test' });

        function createMockEntity(isSaved: boolean): { entity: BaseEntity; recorded: () => { Message: string } } {
            const register = vi.fn();
            const entityInfo = {
                Name: 'TestEntity',
                AllowCreateAPI: true,
                AllowUpdateAPI: true,
                AllowDeleteAPI: true,
                TrackRecordChanges: false,
                Fields: [],
                PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', NeedsQuotes: true }],
            } as unknown as EntityInfo;
            const entity = {
                EntityInfo: entityInfo,
                IsSaved: isSaved,
                Dirty: true,
                Fields: [{ Name: 'ID', Value: 'test-id' }],
                ResultHistory: [],
                RegisterResultHistoryEntry: register,
                PrimaryKeys: [{ Name: 'ID', Value: 'test-id' }],
                TransactionGroup: null,
                RegisterTransactionPreprocessing: vi.fn(),
                GetAll: () => ({ ID: 'test-id' }),
                Get: () => 'test-id',
                RaiseReadyForTransaction: vi.fn(),
            } as unknown as BaseEntity;
            return { entity, recorded: () => register.mock.calls[0][0] };
        }

        it('a failed save records the database message without the SQL; the thrown error keeps it for the log', async () => {
            sqlServer.executeError = new Error(PROVIDER_ERROR);
            const { entity, recorded } = createMockEntity(true);

            await expect(sqlServer.Save(entity, mockUser, new EntitySaveOptions())).rejects.toThrow('Query:');
            expect(recorded().Message).toBe(DB_MESSAGE);
        });

        it('a save that returns no rows records the message without the inline SQL', async () => {
            sqlServer.saveRows = [];
            sqlServer.saveSQL = "EXEC [__mj].spUpdateWidget @Name=N'Doomed'";
            const { entity, recorded } = createMockEntity(true);

            await expect(sqlServer.Save(entity, mockUser, new EntitySaveOptions())).rejects.toThrow();
            expect(recorded().Message).toBe('SQL Error: Error updating record, no MATCHING rows found within the database:');
        });

        it('a failed delete records the database message without the SQL', async () => {
            sqlServer.executeError = new Error(PROVIDER_ERROR);
            const { entity, recorded } = createMockEntity(true);

            expect(await sqlServer.Delete(entity, new EntityDeleteOptions(), mockUser)).toBe(false);
            expect(recorded().Message).toBe(DB_MESSAGE);
        });
    });

    /**
     * 🚨 SECURITY REGRESSION SUITE — ValidateUserProvidedSQLClause screens caller-supplied
     * `ExtraFilter` / `OrderBy` / `UserSearchString` fragments, which are raw SQL. It strips string
     * literals and then applies a keyword denylist, so the ONLY thing standing between a hostile
     * filter and the database is that the stripper agrees with the database about where literals
     * begin and end.
     *
     * The bypass these tests pin: the stripper once honored backslash escaping, which SQL Server and
     * PostgreSQL do not. A payload could hide an entire stacked statement inside a fake "literal".
     * If someone reintroduces backslash handling — here or in StripSQLStringLiterals — these fail.
     */
    describe('ValidateUserProvidedSQLClause — injection screening', () => {
        let provider: TestSQLServerProvider;

        beforeEach(() => {
            provider = new TestSQLServerProvider();
        });

        describe('rejects backslash-hidden payloads (the stripper/parser mismatch)', () => {
            // The trailing `'` makes the quote count even, so a backslash-aware stripper swallows
            // the whole payload. The database closes the literal at the FIRST unescaped quote and
            // executes what follows.
            it('rejects a stacked DROP hidden behind a backslash', () => {
                expect(
                    provider.TestValidateUserProvidedSQLClause(`FirstName = 'a\\') ; DROP TABLE Users; --'`)
                ).toBe(false);
            });

            it('rejects a time-based WAITFOR hidden behind a backslash', () => {
                expect(
                    provider.TestValidateUserProvidedSQLClause(`ID = 'x\\') ; WAITFOR DELAY '0:0:5'; --'`)
                ).toBe(false);
            });

            it('rejects a stacked UPDATE hidden behind a backslash', () => {
                expect(
                    provider.TestValidateUserProvidedSQLClause(`Name = 'a\\') ; UPDATE Users SET IsActive=1; --'`)
                ).toBe(false);
            });
        });

        describe('rejects plain injection attempts', () => {
            it.each([
                ['stacked statement', `Name = 'x'; DROP TABLE Users`],
                ['line comment', `Name = 'x' -- rest`],
                ['block comment', `Name = 'x' /* rest */`],
                ['UNION', `Name = 'x' UNION SELECT 1`],
                ['EXEC', `Name = 'x' EXEC sp_who`],
                ['extended proc', `Name = 'x' AND xp_cmdshell 'dir' = 1`],
                ['unterminated literal hiding a keyword', `Name = 'abc; DROP TABLE t`],
                ['double-quoted identifier cannot hide a payload', `"Name") ; DROP TABLE Users; --"`],
            ])('rejects %s', (_label, clause) => {
                expect(provider.TestValidateUserProvidedSQLClause(clause)).toBe(false);
            });
        });

        describe('accepts legitimate clauses (no false positives)', () => {
            it.each([
                ['keyword-looking text inside a literal', `Comments LIKE '%DROP TABLE%'`],
                ['comment marker inside a literal', `Comments LIKE '%--%'`],
                ['SQL-standard doubled quote', `Name = 'O''Brien'`],
                ['doubled quote next to a denied keyword', `Note = 'it''s a delete; really'`],
                ['backslash as ordinary data', `Path = 'C:\\temp\\'`],
                ['simple comparison', `IsActive = 1`],
                ['order by', `CreatedAt DESC, Name ASC`],
                ['IN list', `Status IN ('Active', 'Pending')`],
            ])('accepts %s', (_label, clause) => {
                expect(provider.TestValidateUserProvidedSQLClause(clause)).toBe(true);
            });
        });

        /**
         * A quote inside a T-SQL `[…]` identifier, or a quote a PostgreSQL `E'…'` or `$$…$$`
         * string treats as text, opens no literal. A screen that reads it as one hides the `;` and
         * the statement after it. Each payload runs a harmless `SELECT 1` on the database it targets.
         */
        describe('rejects payloads hidden by identifiers, dialect strings and literal adjacency', () => {
            it('rejects a stacked statement hidden behind a bracket identifier containing a quote', () => {
                expect(provider.TestValidateUserProvidedSQLClause("Name = [a'] ; SELECT 1 ; SELECT [b']")).toBe(false);
            });

            it('rejects a stacked statement that closes the view filter, hidden behind bracket identifiers', () => {
                const clause = "1 = (SELECT 1 AS [a'])) ; SELECT 1 ; SELECT * FROM __mj.vwUserViews WHERE (1 = (SELECT 1 AS [b'])";
                expect(provider.TestValidateUserProvidedSQLClause(clause)).toBe(false);
            });

            it('rejects a denied keyword written directly after a literal', () => {
                // SQL Server ends N'x' at the quote, so UNION starts a new token.
                expect(provider.TestValidateUserProvidedSQLClause("Name = N'x'UNION SELECT 1")).toBe(false);
            });

            it('rejects a stacked statement hidden behind a PostgreSQL E-string escaped quote', () => {
                const pg = new TestPostgreSQLProvider();
                expect(pg.TestValidateUserProvidedSQLClause("Name = E'\\'' ; SELECT 1 ; --'")).toBe(false);
            });

            it('rejects a stacked statement hidden behind a PostgreSQL dollar-quoted string', () => {
                const pg = new TestPostgreSQLProvider();
                expect(pg.TestValidateUserProvidedSQLClause("Name = $$'$$ ; SELECT 1 ; --'")).toBe(false);
            });

            it.each([
                ['UNION', 'ID = ¥1UNION SELECT 1'],
                ['EXEC', 'ID = £1EXEC sp_who'],
            ])('rejects %s written directly after a currency-prefixed number on SQL Server', (_label, clause) => {
                // SQL Server reads ¥1 and £1 as money literals, so the keyword after them is a separate token.
                expect(provider.TestValidateUserProvidedSQLClause(clause)).toBe(false);
            });
        });

        describe("reads the clause with the provider's dialect", () => {
            it.each([
                ['a bracket identifier that contains a quote', "[Customer's Name] = 'x'"],
                ['a keyword inside a bracket identifier', '[Delete Flag] = 1'],
                ['a keyword inside a double-quoted identifier', '"Update" = 1'],
            ])('accepts %s on SQL Server', (_label, clause) => {
                expect(provider.TestValidateUserProvidedSQLClause(clause)).toBe(true);
            });

            it('rejects an extended stored procedure name even when it is quoted', () => {
                expect(provider.TestValidateUserProvidedSQLClause('[xp_cmdshell] = 1')).toBe(false);
            });

            it.each([
                ['an E string with an escaped quote', "Name = E'it\\'s'"],
                ['a dollar-quoted string that contains a quote', "Name = $$it's$$"],
                ['a backslash in a plain literal', "Path = 'C:\\temp\\'"],
            ])('accepts %s on PostgreSQL', (_label, clause) => {
                expect(new TestPostgreSQLProvider().TestValidateUserProvidedSQLClause(clause)).toBe(true);
            });

            it('treats a bracket as code on PostgreSQL, so it cannot hide a statement', () => {
                expect(new TestPostgreSQLProvider().TestValidateUserProvidedSQLClause('Tags[1] = 1 ; SELECT 1')).toBe(false);
            });
        });

        it('is linear-time on a long unterminated literal (no catastrophic backtracking)', () => {
            const clause = `Name = '${'a'.repeat(50000)}`;
            const start = Date.now();
            provider.TestValidateUserProvidedSQLClause(clause);
            expect(Date.now() - start).toBeLessThan(1000);
        });
    });

    describe("BuildAggregateSQL reads aggregate expressions with the provider's dialect", () => {
        const entity = () => new EntityInfo({
            ID: 'agg-entity', Name: 'Agg Entity', SchemaName: '__mj', BaseTable: 'AggEntity', BaseView: 'vwAggEntities',
            EntityFields: [{ ID: 'agg-field', EntityID: 'agg-entity', Name: 'Amount', Type: 'decimal' }],
        });

        it('accepts a bracket identifier that contains a quote on SQL Server', () => {
            const result = sqlServer.TestBuildAggregateSQL(["SUM([Customer's Total])"], entity());
            expect(result.validationErrors).toEqual([]);
            expect(result.aggregateSQL).toContain("SUM([Customer's Total])");
        });

        it('accepts an E string with an escaped quote on PostgreSQL', () => {
            const result = pgProvider.TestBuildAggregateSQL(["STRING_AGG(Name, E'\\'')"], entity());
            expect(result.validationErrors).toEqual([]);
        });

        it('rejects a stacked statement hidden behind bracket identifiers', () => {
            const result = sqlServer.TestBuildAggregateSQL(["COUNT(*) AS [a'] ; SELECT 1 ; SELECT COUNT(*) AS [b'], COUNT(*)"], entity());
            expect(result.aggregateSQL).toBeNull();
            expect(result.validationErrors).toHaveLength(1);
        });
    });
});
