import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';
import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityInfo,
    EntityFieldTSType,
    EntitySaveOptions,
    UserInfo,
    type RunViewParameters,
} from '@memberjunction/core';
import { DoomedTransactionError, NamedQueryParameter, TypedQueryParameter } from '@memberjunction/generic-database-provider';

/**
 * Helper: build a minimal EntityInfo-like object with the given field names.
 * quoteIdentifiersInSQL only accesses `entityInfo.Fields[].Name`.
 */
function mockEntityInfo(fieldNames: string[]): EntityInfo {
    return {
        Fields: fieldNames.map(name => ({ Name: name })),
    } as unknown as EntityInfo;
}

/**
 * Helper: build a minimal EntityInfo with mixed-type fields. Each entry is
 * `{name, tsType}` so callers can mark a field as Boolean for the bool-coercion
 * tests without having to construct a full EntityFieldInfo.
 */
function mockEntityInfoTyped(fields: Array<{ name: string; tsType: EntityFieldTSType }>): EntityInfo {
    return {
        Fields: fields.map(f => ({ Name: f.name, TSType: f.tsType })),
    } as unknown as EntityInfo;
}

/** Type alias for accessing private quoting methods in tests */
type ProviderWithQuoting = {
    quoteIdentifiersInSQL(sql: string, entityInfo: EntityInfo): string;
    quoteFieldNamesInToken(token: string, fieldNames: Set<string>): string;
    coerceBooleanLiteralsInSQL(sql: string, entityInfo: EntityInfo): string;
    TransformExternalSQLClause(clause: string, entityInfo: EntityInfo): string;
    PrepareExtraFilterSQL(
        extraFilter: string,
        entityInfo: EntityInfo,
        parameters?: RunViewParameters,
        queryParameters?: NamedQueryParameter[],
    ): string;
};

// Mock pg module
vi.mock('pg', () => {
    const mockClient = {
        query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
        release: vi.fn(),
    };

    const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        query: vi.fn().mockResolvedValue({ rows: [] }),
        end: vi.fn().mockResolvedValue(undefined),
    };

    return {
        default: {
            Pool: vi.fn(() => mockPool),
        },
    };
});

describe('PostgreSQLDataProvider', () => {
    let provider: PostgreSQLDataProvider;

    beforeEach(() => {
        provider = new PostgreSQLDataProvider();
    });

    describe('PlatformKey', () => {
        it('should return postgresql', () => {
            expect(provider.PlatformKey).toBe('postgresql');
        });
    });

    describe('Dialect', () => {
        it('should return a PostgreSQLDialect instance', () => {
            const dialect = provider.Dialect;
            expect(dialect.PlatformKey).toBe('postgresql');
        });
    });

    describe('ProviderType', () => {
        it('should return Database type', () => {
            // ProviderType.Database = 'Database'
            expect(provider.ProviderType).toBeDefined();
        });
    });

    describe('ResolveSQL (inherited)', () => {
        it('should return string as-is', () => {
            expect(provider.ResolveSQL("Status = 'Active'")).toBe("Status = 'Active'");
        });

        it('should resolve PlatformSQL for postgresql', () => {
            const platformSQL = {
                default: "Status = 'Active'",
                sqlserver: "[Status] = 1",
                postgresql: '"Status" = true',
            };
            expect(provider.ResolveSQL(platformSQL)).toBe('"Status" = true');
        });

        it('should fall back to default when postgresql variant is missing', () => {
            const platformSQL = {
                default: "Status = 'Active'",
                sqlserver: "[Status] = 1",
            };
            expect(provider.ResolveSQL(platformSQL)).toBe("Status = 'Active'");
        });

        it('should return empty string for null', () => {
            expect(provider.ResolveSQL(null)).toBe('');
        });

        it('should return empty string for undefined', () => {
            expect(provider.ResolveSQL(undefined)).toBe('');
        });
    });

    describe('InstanceConnectionString', () => {
        it('should return empty string when not configured', () => {
            expect(provider.InstanceConnectionString).toBe('');
        });
    });

    describe('ConfigData', () => {
        it('should throw when not configured', () => {
            expect(() => provider.ConfigData).toThrow('not configured');
        });
    });

    describe('CreateTransactionGroup', () => {
        it('should return a PostgreSQLTransactionGroup instance', async () => {
            const group = await provider.CreateTransactionGroup();
            expect(group).toBeDefined();
            expect(group.Status).toBe('Pending');
        });
    });

    describe('Transaction nesting (savepoint-based)', () => {
        // Test wiring: replace the connection manager's AcquireClient so we can
        // capture the queries the provider issues. This is the lightest-weight
        // way to validate nesting semantics without spinning up real PG.
        type CapturedClient = {
            queries: string[];
            query: (sql: string) => Promise<{ rows: unknown[] }>;
            release: () => void;
            released: boolean;
        };

        function installFakeClient(p: PostgreSQLDataProvider): CapturedClient {
            const client: CapturedClient = {
                queries: [],
                released: false,
                query: vi.fn(async (sql: string) => {
                    client.queries.push(sql);
                    return { rows: [] };
                }) as unknown as (sql: string) => Promise<{ rows: unknown[] }>,
                release: vi.fn(() => { client.released = true; }) as unknown as () => void,
            };
            // Replace the private connection manager's AcquireClient with a stub.
            const cm = (p as unknown as { _connectionManager: { AcquireClient: () => Promise<unknown> } })._connectionManager;
            cm.AcquireClient = vi.fn(async () => client) as unknown as typeof cm.AcquireClient;
            return client;
        }

        it('depth==1: BeginTransaction issues BEGIN on the acquired client', async () => {
            const client = installFakeClient(provider);
            await provider.BeginTransaction();
            expect(client.queries).toEqual(['BEGIN']);
            expect(provider.IsInTransaction).toBe(true);
            expect(provider.TransactionDepth).toBe(1);
        });

        it('depth>1: nested Begin issues SAVEPOINT instead of new BEGIN', async () => {
            const client = installFakeClient(provider);
            await provider.BeginTransaction();
            await provider.BeginTransaction();
            await provider.BeginTransaction();
            expect(client.queries).toEqual(['BEGIN', 'SAVEPOINT mj_sp_1', 'SAVEPOINT mj_sp_2']);
            expect(provider.TransactionDepth).toBe(3);
        });

        it('Commit at depth>1 issues RELEASE SAVEPOINT, depth-1 issues COMMIT and releases client', async () => {
            const client = installFakeClient(provider);
            await provider.BeginTransaction();    // depth 1
            await provider.BeginTransaction();    // depth 2
            await provider.CommitTransaction();   // releases sp, depth 1
            expect(provider.TransactionDepth).toBe(1);
            expect(client.queries.at(-1)).toBe('RELEASE SAVEPOINT mj_sp_1');
            expect(client.released).toBe(false); // still in outer

            await provider.CommitTransaction();   // commits outer
            expect(client.queries.at(-1)).toBe('COMMIT');
            expect(client.released).toBe(true);
            expect(provider.TransactionDepth).toBe(0);
            expect(provider.IsInTransaction).toBe(false);
        });

        it('Rollback at depth>1 rolls back to + releases savepoint without affecting outer', async () => {
            const client = installFakeClient(provider);
            await provider.BeginTransaction();
            await provider.BeginTransaction();
            await provider.RollbackTransaction();
            expect(provider.TransactionDepth).toBe(1);
            // Last two queries should be the rollback-to + release of the savepoint
            expect(client.queries.slice(-2)).toEqual(['ROLLBACK TO SAVEPOINT mj_sp_1', 'RELEASE SAVEPOINT mj_sp_1']);
            expect(client.released).toBe(false); // outer transaction still active

            await provider.CommitTransaction();   // outer commits successfully
            expect(client.released).toBe(true);
        });

        it('Rollback at depth==1 issues ROLLBACK and releases client', async () => {
            const client = installFakeClient(provider);
            await provider.BeginTransaction();
            await provider.RollbackTransaction();
            expect(client.queries.at(-1)).toBe('ROLLBACK');
            expect(client.released).toBe(true);
            expect(provider.TransactionDepth).toBe(0);
        });

        it('Commit/Rollback without active transaction throws', async () => {
            await expect(provider.CommitTransaction()).rejects.toThrow('No active transaction');
            await expect(provider.RollbackTransaction()).rejects.toThrow('No active transaction');
        });

        it('Savepoint counter is fresh after the outer transaction commits', async () => {
            const client = installFakeClient(provider);
            await provider.BeginTransaction();
            await provider.BeginTransaction();      // mj_sp_1
            await provider.CommitTransaction();     // RELEASE mj_sp_1
            await provider.CommitTransaction();     // outer COMMIT, resets counter
            // Re-installing a client because the previous one was released
            const client2 = installFakeClient(provider);
            await provider.BeginTransaction();
            await provider.BeginTransaction();      // should be mj_sp_1 again, not mj_sp_2
            expect(client2.queries.at(-1)).toBe('SAVEPOINT mj_sp_1');
        });

        it('IsInTransaction tracks TransactionDepth through begin/begin/commit/commit (C10)', async () => {
            installFakeClient(provider);
            expect(provider.IsInTransaction).toBe(false);
            expect(provider.TransactionDepth).toBe(0);
            await provider.BeginTransaction();
            expect(provider.IsInTransaction).toBe(true);
            expect(provider.TransactionDepth).toBe(1);
            await provider.BeginTransaction();
            expect(provider.IsInTransaction).toBe(true);
            expect(provider.TransactionDepth).toBe(2);
            await provider.CommitTransaction();
            expect(provider.IsInTransaction).toBe(true);
            expect(provider.TransactionDepth).toBe(1);
            await provider.CommitTransaction();
            expect(provider.IsInTransaction).toBe(false);
            expect(provider.TransactionDepth).toBe(0);
        });

        it('failed nested ROLLBACK TO abandons the client and resets depth (B3/C8)', async () => {
            const client = installFakeClient(provider);
            client.query = vi.fn(async (sql: string) => {
                client.queries.push(sql);
                if (sql.startsWith('ROLLBACK TO')) {
                    throw Object.assign(new Error('savepoint "mj_sp_1" does not exist'), { code: '3B001' });
                }
                return { rows: [] };
            }) as unknown as typeof client.query;
            await provider.BeginTransaction();
            await provider.BeginTransaction();
            await provider.RollbackTransaction();
            expect(provider.TransactionDepth).toBe(1);
            expect(client.released).toBe(true);
            await provider.RollbackTransaction();
            expect(provider.TransactionDepth).toBe(0);
        });

        it('failed outer COMMIT still releases the client (C6)', async () => {
            const client = installFakeClient(provider);
            client.query = vi.fn(async (sql: string) => {
                client.queries.push(sql);
                if (sql === 'COMMIT') {
                    throw new Error('commit failed');
                }
                return { rows: [] };
            }) as unknown as typeof client.query;
            await provider.BeginTransaction();
            await expect(provider.CommitTransaction()).rejects.toThrow(/commit failed/);
            expect(provider.TransactionDepth).toBe(0);
            expect(client.released).toBe(true);
            expect(client.queries).toContain('ROLLBACK');
        });

        it('COMMIT that PostgreSQL turned into ROLLBACK rejects instead of reporting success', async () => {
            const client = installFakeClient(provider);
            client.query = vi.fn(async (sql: string) => {
                client.queries.push(sql);
                // What PostgreSQL answers to COMMIT once an earlier statement aborted the transaction.
                return sql === 'COMMIT' ? { rows: [], command: 'ROLLBACK' } : { rows: [], command: sql };
            }) as unknown as typeof client.query;
            await provider.BeginTransaction();
            await expect(provider.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
            expect(provider.TransactionDepth).toBe(0);
            expect(client.released).toBe(true);
        });

        it('a nested begin on a transaction that is gone (25P01) also dooms it', async () => {
            const client = installFakeClient(provider);
            client.query = vi.fn(async (sql: string) => {
                client.queries.push(sql);
                if (sql.startsWith('SAVEPOINT')) {
                    throw Object.assign(new Error('there is no transaction in progress'), { code: '25P01' });
                }
                return { rows: [] };
            }) as unknown as typeof client.query;
            await provider.BeginTransaction();
            await expect(provider.BeginTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
            await provider.RollbackTransaction();
        });

        it('ExecuteSQL without connectionSource throws while doomed (H6)', async () => {
            const client = installFakeClient(provider);
            client.query = vi.fn(async (sql: string) => {
                client.queries.push(sql);
                if (sql.startsWith('SAVEPOINT')) {
                    throw Object.assign(new Error('current transaction is aborted, commands ignored until end of transaction block'), { code: '25P02' });
                }
                return { rows: [] };
            }) as unknown as typeof client.query;
            await provider.BeginTransaction();
            await expect(provider.BeginTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
            await expect(provider.ExecuteSQL('UPDATE orders SET status = 1')).rejects.toBeInstanceOf(DoomedTransactionError);
            const poolQuery = vi.fn(async () => ({ rows: [{ ok: 1 }] }));
            await provider.ExecuteSQL('SELECT 1', undefined, { connectionSource: { query: poolQuery } });
            expect(poolQuery).toHaveBeenCalled();
            await provider.RollbackTransaction();
        });

        it('RELEASE SAVEPOINT failure dooms and pops the frame (P4/C11)', async () => {
            const client = installFakeClient(provider);
            client.query = vi.fn(async (sql: string) => {
                client.queries.push(sql);
                if (sql.startsWith('RELEASE')) {
                    throw Object.assign(new Error('current transaction is aborted, commands ignored until end of transaction block'), { code: '25P02' });
                }
                return { rows: [] };
            }) as unknown as typeof client.query;
            await provider.BeginTransaction();
            await provider.BeginTransaction();
            await expect(provider.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
            expect(provider.TransactionDepth).toBe(1);
            expect(client.released).toBe(true);
            expect(client.queries).toContain('ROLLBACK');
            await expect(provider.CommitTransaction()).rejects.toBeInstanceOf(DoomedTransactionError);
            expect(provider.TransactionDepth).toBe(0);
        });
    });

    describe('GetCurrentUser', () => {
        it('should return null when called without auth context', async () => {
            // Access the protected method via type assertion for testing
            const providerWithAccess = provider as unknown as { GetCurrentUser(): Promise<unknown> };
            const result = await providerWithAccess.GetCurrentUser();
            expect(result).toBeNull();
        });
    });

    describe('stub methods', () => {
        it('GetRecordChanges should return empty array', async () => {
            // Mock ExecuteSQL to return empty results
            vi.spyOn(provider, 'ExecuteSQL').mockResolvedValueOnce([]);
            const ck = new CompositeKey([{ FieldName: 'ID', Value: 'test-id' }]);
            const result = await provider.GetRecordChanges('Entity', ck);
            expect(result).toEqual([]);
        });

        it('GetRecordFavoriteStatus should return false', async () => {
            // Mock ExecuteSQL to return empty results (no favorite found)
            vi.spyOn(provider, 'ExecuteSQL').mockResolvedValueOnce([]);
            const ck = new CompositeKey([{ FieldName: 'ID', Value: 'test-id' }]);
            const result = await provider.GetRecordFavoriteStatus('user1', 'Entity', ck);
            expect(result).toBe(false);
        });

        it('GetRecordDependencies should reject an entity that is not in metadata', async () => {
            // Previously this returned [] for an unknown entity, because it bailed out as soon as no
            // foreign-key dependents were found. Now that polymorphic dependents are also queried,
            // an unresolvable entity is an error rather than an answer: telling a caller that is
            // about to delete a record "nothing depends on this" when we could not look is exactly
            // the orphaning this path exists to prevent.
            await expect(provider.GetRecordDependencies('Entity', {} as never)).rejects.toThrow(
                /not found in metadata/i,
            );
        });

        it('GetRecordDuplicates should throw without contextUser', async () => {
            await expect(provider.GetRecordDuplicates({} as never)).rejects.toThrow('User context is required');
        });

        it('MergeRecords should throw for invalid entity', async () => {
            await expect(provider.MergeRecords({ EntityName: 'nonexistent' } as never)).rejects.toThrow('does not allow record merging');
        });

        it('FindISAChildEntity should return null for entity with no children', async () => {
            // Provide an EntityInfo-like object with empty ChildEntities
            const mockEntityInfo = { ChildEntities: [] } as never;
            const result = await provider.FindISAChildEntity(mockEntityInfo, 'pk1');
            expect(result).toBeNull();
        });
    });

    describe('quoteIdentifiersInSQL', () => {
        let quoter: ProviderWithQuoting;

        beforeEach(() => {
            // Access private methods via type assertion
            quoter = provider as unknown as ProviderWithQuoting;
        });

        it('should quote bare field names with double quotes', () => {
            const ei = mockEntityInfo(['Entity', 'RecordID', 'ChangedAt']);
            const result = quoter.quoteIdentifiersInSQL(
                "Entity = 'Users' AND RecordID = 'abc'",
                ei,
            );
            expect(result).toBe(`"Entity" = 'Users' AND "RecordID" = 'abc'`);
        });

        it('should NOT corrupt field names inside single-quoted string values (bug fix)', () => {
            // This was the Record Changes bug: RecordID='ID|uuid' had 'ID' inside
            // the value corrupted to '"ID"' by the field-name regex.
            const ei = mockEntityInfo(['ID', 'Entity', 'RecordID']);
            const result = quoter.quoteIdentifiersInSQL(
                "Entity='MJ: Action Categories' AND RecordID='ID|0750dceb-123a-485d-9052-c72fc7bfa5f8'",
                ei,
            );
            // The value portion must stay untouched
            expect(result).toContain("'ID|0750dceb-123a-485d-9052-c72fc7bfa5f8'");
            // The RecordID field name should be quoted
            expect(result).toContain('"RecordID"=');
            // ID inside the value must NOT be double-quoted
            expect(result).not.toContain(`'"ID"|`);
        });

        it('should handle value containing a field name with no space around =', () => {
            const ei = mockEntityInfo(['Status', 'Name']);
            const result = quoter.quoteIdentifiersInSQL(
                "Status='Name is valid'",
                ei,
            );
            // Status (the field) should be quoted; 'Name is valid' string untouched
            expect(result).toContain('"Status"=');
            expect(result).toContain("'Name is valid'");
        });

        it('should leave already-quoted identifiers untouched', () => {
            const ei = mockEntityInfo(['Entity', 'RecordID']);
            const result = quoter.quoteIdentifiersInSQL(
                `"Entity" = 'Users'`,
                ei,
            );
            // Should not double-quote: "Entity" stays as-is
            expect(result).toBe(`"Entity" = 'Users'`);
        });

        it('should convert SQL Server bracket notation to PG double-quote notation', () => {
            const ei = mockEntityInfo(['ColumnName']);
            const result = quoter.quoteIdentifiersInSQL(
                "[ColumnName] = 'value'",
                ei,
            );
            expect(result).toContain('"ColumnName"');
            // No brackets should remain
            expect(result).not.toContain('[');
            expect(result).not.toContain(']');
        });

        it('should handle OrderBy-style expressions', () => {
            const ei = mockEntityInfo(['ChangedAt', 'Entity']);
            const result = quoter.quoteIdentifiersInSQL(
                'ChangedAt DESC',
                ei,
            );
            expect(result).toBe('"ChangedAt" DESC');
        });

        it('should be case-insensitive when matching field names', () => {
            const ei = mockEntityInfo(['UserID']);
            const result = quoter.quoteIdentifiersInSQL(
                "userid = 'abc'",
                ei,
            );
            // Should produce "UserID" (the canonical casing from the field definition)
            expect(result).toContain('"UserID"');
        });

        it('should return original string when no fields match', () => {
            const ei = mockEntityInfo(['Foo', 'Bar']);
            const result = quoter.quoteIdentifiersInSQL(
                "NoMatch = 'test'",
                ei,
            );
            expect(result).toBe("NoMatch = 'test'");
        });

        it('should return original string for empty input', () => {
            const ei = mockEntityInfo(['ID']);
            expect(quoter.quoteIdentifiersInSQL('', ei)).toBe('');
        });

        it('should handle multiple conditions joined by AND/OR', () => {
            const ei = mockEntityInfo(['Entity', 'Status', 'RecordID']);
            const result = quoter.quoteIdentifiersInSQL(
                "Entity = 'Users' AND Status = 'Active' OR RecordID = '123'",
                ei,
            );
            expect(result).toContain('"Entity"');
            expect(result).toContain('"Status"');
            expect(result).toContain('"RecordID"');
            // Values must be preserved
            expect(result).toContain("'Users'");
            expect(result).toContain("'Active'");
            expect(result).toContain("'123'");
        });

        it('should handle IS NULL and IS NOT NULL', () => {
            const ei = mockEntityInfo(['DeletedAt']);
            const result = quoter.quoteIdentifiersInSQL(
                'DeletedAt IS NULL',
                ei,
            );
            expect(result).toBe('"DeletedAt" IS NULL');
        });

        it('should handle IN clause with parenthesized values', () => {
            const ei = mockEntityInfo(['Status']);
            const result = quoter.quoteIdentifiersInSQL(
                "Status IN ('Active','Inactive')",
                ei,
            );
            expect(result).toContain('"Status"');
            expect(result).toContain("'Active'");
            expect(result).toContain("'Inactive'");
        });

        it('should handle composite key value with pipe separator', () => {
            // Real-world case: Record Changes uses composite key format "ID|uuid"
            const ei = mockEntityInfo(['ID', 'RecordID', 'Entity']);
            const result = quoter.quoteIdentifiersInSQL(
                "RecordID='ID|550e8400-e29b-41d4-a716-446655440000'",
                ei,
            );
            expect(result).toBe(`"RecordID"='ID|550e8400-e29b-41d4-a716-446655440000'`);
        });
    });

    describe('quoteFieldNamesInToken', () => {
        let quoter: ProviderWithQuoting;

        beforeEach(() => {
            quoter = provider as unknown as ProviderWithQuoting;
        });

        it('should replace a bare field name with double-quoted version', () => {
            const fields = new Set(['Entity']);
            expect(quoter.quoteFieldNamesInToken('Entity', fields)).toBe('"Entity"');
        });

        it('should handle field name at start of compound token', () => {
            const fields = new Set(['Status']);
            expect(quoter.quoteFieldNamesInToken('Status=', fields)).toBe('"Status"=');
        });

        it('should replace multiple field names in one token', () => {
            // Unlikely in practice but tests the loop behavior
            const fields = new Set(['A', 'B']);
            expect(quoter.quoteFieldNamesInToken('A+B', fields)).toBe('"A"+"B"');
        });

        it('should not replace partial matches', () => {
            const fields = new Set(['ID']);
            // "VALID" contains "ID" but not at a word boundary
            expect(quoter.quoteFieldNamesInToken('VALID', fields)).toBe('VALID');
        });

        /**
         * PostgreSQL identifiers may legally contain regex metacharacters. Both
         * sides of the substitution used to mishandle them: `fieldName` was
         * interpolated into the `RegExp` raw (so `$` acted as an end-anchor and the
         * pattern matched nothing), and the quoted identifier was passed as a string
         * replacement (so `$$` would collapse). See issue #3171.
         */
        it('quotes a field name containing $', () => {
            const fields = new Set(['a$$b']);
            expect(quoter.quoteFieldNamesInToken('a$$b', fields)).toBe('"a$$b"');
        });

        it('does not let a metacharacter name match unrelated text', () => {
            const fields = new Set(['a.b']);
            // Without escaping, '.' matched any character and 'axb' was wrongly
            // quoted as this column. It must now match a literal dot only.
            expect(quoter.quoteFieldNamesInToken('axb', fields)).toBe('axb');
        });

        it('quotes a metacharacter name where it does match', () => {
            const fields = new Set(['a.b']);
            expect(quoter.quoteFieldNamesInToken('a.b', fields)).toBe('"a.b"');
        });

        /**
         * Separate, pre-existing limitation of the `\b` anchoring, not of the
         * escaping: a name ending in a non-word character (`)`) has no word
         * boundary after it, so the pattern cannot match however it is escaped.
         * Recorded so the gap is visible rather than assumed handled.
         */
        it('does not quote a field name ending in a non-word character', () => {
            const fields = new Set(['Amount(USD)']);
            expect(quoter.quoteFieldNamesInToken('Amount(USD)', fields)).toBe('Amount(USD)');
        });

        it('does not quote $1 bound parameter tokens and still quotes @FieldName (PG unary abs operator)', () => {
            const fields = new Set(['Status', 'UserID']);
            expect(quoter.quoteFieldNamesInToken('UserID=$1', fields)).toBe('"UserID"=$1');
            expect(quoter.quoteFieldNamesInToken('@Status', fields)).toBe('@"Status"');
        });
    });

    /**
     * Bool literals in user-provided SQL filters (`IsActive = 1`,
     * `IsAutoGenerated = 0`) are widespread across MJ — engines, agents,
     * dashboards all use SQL Server's bit-as-integer convention. PG rejects
     * those with `operator does not exist: boolean = integer`. The provider's
     * filter rewriter coerces them to `TRUE`/`FALSE` for boolean fields.
     */
    describe('coerceBooleanLiteralsInSQL (bit literal → bool coercion)', () => {
        let provider: PostgreSQLDataProvider;
        let coercer: ProviderWithQuoting;

        beforeEach(() => {
            provider = new PostgreSQLDataProvider();
            coercer = provider as unknown as ProviderWithQuoting;
        });

        it('rewrites = 1 to = TRUE for boolean fields', () => {
            const ei = mockEntityInfoTyped([{ name: 'IsActive', tsType: EntityFieldTSType.Boolean }]);
            expect(coercer.coerceBooleanLiteralsInSQL('"IsActive" = 1', ei))
                .toBe('"IsActive" = TRUE');
        });

        it('rewrites = 0 to = FALSE for boolean fields', () => {
            const ei = mockEntityInfoTyped([{ name: 'IsActive', tsType: EntityFieldTSType.Boolean }]);
            expect(coercer.coerceBooleanLiteralsInSQL('"IsActive" = 0', ei))
                .toBe('"IsActive" = FALSE');
        });

        it('rewrites != 1 / <> 1 to != TRUE / <> TRUE for boolean fields', () => {
            const ei = mockEntityInfoTyped([{ name: 'IsActive', tsType: EntityFieldTSType.Boolean }]);
            expect(coercer.coerceBooleanLiteralsInSQL('"IsActive" != 1', ei))
                .toBe('"IsActive" != TRUE');
            expect(coercer.coerceBooleanLiteralsInSQL('"IsActive" <> 0', ei))
                .toBe('"IsActive" <> FALSE');
        });

        it('handles quoted bit literals (\'1\' / \'0\')', () => {
            const ei = mockEntityInfoTyped([{ name: 'IsActive', tsType: EntityFieldTSType.Boolean }]);
            expect(coercer.coerceBooleanLiteralsInSQL("\"IsActive\" = '1'", ei))
                .toBe('"IsActive" = TRUE');
        });

        it('does NOT rewrite non-boolean fields', () => {
            // Status is a String field; the literal `1` is meaningful (could
            // be a code/value comparison) and must not be coerced.
            const ei = mockEntityInfoTyped([{ name: 'Status', tsType: EntityFieldTSType.String }]);
            expect(coercer.coerceBooleanLiteralsInSQL('"Status" = 1', ei))
                .toBe('"Status" = 1');
        });

        it('leaves TRUE / FALSE the caller already wrote alone', () => {
            const ei = mockEntityInfoTyped([{ name: 'IsActive', tsType: EntityFieldTSType.Boolean }]);
            expect(coercer.coerceBooleanLiteralsInSQL('"IsActive" = TRUE', ei))
                .toBe('"IsActive" = TRUE');
        });

        it('rewrites multiple boolean fields in compound predicates', () => {
            const ei = mockEntityInfoTyped([
                { name: 'IsAutoGenerated', tsType: EntityFieldTSType.Boolean },
                { name: 'Status', tsType: EntityFieldTSType.String },
            ]);
            const input = `"IsAutoGenerated" = 1 AND "Status" = 'Active'`;
            expect(coercer.coerceBooleanLiteralsInSQL(input, ei))
                .toBe(`"IsAutoGenerated" = TRUE AND "Status" = 'Active'`);
        });

        it('does NOT rewrite a 0/1 in a numeric column comparison even if a bool col with similar name exists', () => {
            // No name collision to test here — coercer only touches columns
            // that match a Boolean field's exact name. Non-bool stays literal.
            const ei = mockEntityInfoTyped([
                { name: 'Priority', tsType: EntityFieldTSType.Number },
            ]);
            expect(coercer.coerceBooleanLiteralsInSQL('"Priority" = 1', ei))
                .toBe('"Priority" = 1');
        });

        it('TransformExternalSQLClause runs identifier-quote AND bool-coerce together', () => {
            // End-to-end: bare identifier IsActive should get quoted AND its
            // bit literal coerced in one pass. (quoteIdentifiersInSQL inserts
            // spaces around tokens — we just check both transforms applied.)
            const ei = mockEntityInfoTyped([{ name: 'IsActive', tsType: EntityFieldTSType.Boolean }]);
            const transformer = provider as unknown as ProviderWithQuoting;
            const out = transformer.TransformExternalSQLClause('IsActive=1', ei);
            expect(out).toContain('"IsActive"');
            expect(out).toContain('TRUE');
            expect(out).not.toMatch(/=\s*1\b/); // no bare bit literal remains
        });

        it('PrepareExtraFilterSQL binds scalar and array parameters to $1..$N, transforms identifiers/booleans, and passes balance checks', () => {
            const ei = mockEntityInfoTyped([
                { name: 'Name', tsType: EntityFieldTSType.String },
                { name: 'IsActive', tsType: EntityFieldTSType.Boolean },
            ]);
            const transformer = provider as unknown as ProviderWithQuoting;

            const scalarParams: NamedQueryParameter[] = [];
            const scalarOut = transformer.PrepareExtraFilterSQL('Name = @Name', ei, { Name: 'Alice' }, scalarParams);
            expect(scalarOut).toBe('"Name" = $1');
            expect(scalarParams).toEqual([new NamedQueryParameter('$1', 'Alice')]);

            const listParams: NamedQueryParameter[] = [];
            const listOut = transformer.PrepareExtraFilterSQL(
                'Name IN (@names) AND IsActive = 1',
                ei,
                { names: ['Alice', 'Bob'] },
                listParams,
            );
            expect(listOut).toBe('("Name" IN ($1, $2)) AND ("IsActive" = TRUE)');
            expect(listParams).toEqual([
                new NamedQueryParameter('$1', 'Alice'),
                new NamedQueryParameter('$2', 'Bob'),
            ]);

            // Caller-supplied $1 or dollar-quoted strings are still refused before binding
            expect(() => transformer.PrepareExtraFilterSQL('Name = $1', ei, { Name: 'Alice' }, [])).toThrow(/dollar/);
            expect(() => transformer.PrepareExtraFilterSQL('Name = $$Alice$$', ei, undefined, [])).toThrow(/dollar/);
        });
    });

    describe('ValidateDeleteResult', () => {
        // The override must accept both result shapes that PG sprocs use:
        //   - Legacy `{ "_result_id": <uuid> }` from baseline migration sprocs
        //   - Current `{ "<PKName>": <uuid> }` from latest codegen template
        // and reject anything that doesn't match the expected primary key.

        type Validator = {
            ValidateDeleteResult(
                entity: { PrimaryKeys: { Name: string; Value: unknown }[] },
                rawResult: Record<string, unknown>[],
                entityResult: { Message?: string },
            ): boolean;
        };

        function buildEntity(pks: { Name: string; Value: unknown }[]) {
            // FirstPrimaryKey mirrors BaseEntity's accessor, which the single-PK path reads.
            return { PrimaryKeys: pks, FirstPrimaryKey: pks[0] } as unknown as Parameters<Validator['ValidateDeleteResult']>[0];
        }

        let validator: Validator;
        beforeEach(() => {
            validator = provider as unknown as Validator;
        });

        it('returns true when single-PK result matches via PK-named column (current codegen shape)', () => {
            const entity = buildEntity([{ Name: 'ID', Value: 'abc' }]);
            const result = { Message: '' };
            expect(validator.ValidateDeleteResult(entity, [{ ID: 'abc' }], result)).toBe(true);
        });

        it('returns true when single-PK result matches via legacy _result_id column', () => {
            const entity = buildEntity([{ Name: 'ID', Value: 'abc' }]);
            const result = { Message: '' };
            expect(validator.ValidateDeleteResult(entity, [{ _result_id: 'abc' }], result)).toBe(true);
        });

        it('returns false and sets message when single-PK result has wrong value', () => {
            const entity = buildEntity([{ Name: 'ID', Value: 'expected' }]);
            const result: { Message?: string } = {};
            expect(validator.ValidateDeleteResult(entity, [{ _result_id: 'wrong' }], result)).toBe(false);
            expect(result.Message).toContain('ID=expected');
        });

        it('returns false when sproc reports zero rows (NULL result)', () => {
            const entity = buildEntity([{ Name: 'ID', Value: 'abc' }]);
            const result: { Message?: string } = {};
            expect(validator.ValidateDeleteResult(entity, [{ _result_id: null }], result)).toBe(false);
            expect(result.Message).toContain('ID=abc');
        });

        it('returns false on empty result', () => {
            const entity = buildEntity([{ Name: 'ID', Value: 'abc' }]);
            expect(validator.ValidateDeleteResult(entity, [], { Message: '' })).toBe(false);
        });

        it('compound PK requires every key matched by name (legacy _result_id is single-PK only)', () => {
            const entity = buildEntity([
                { Name: 'TagAID', Value: 'a1' },
                { Name: 'TagBID', Value: 'b1' },
            ]);
            const result: { Message?: string } = {};
            expect(validator.ValidateDeleteResult(entity, [{ TagAID: 'a1', TagBID: 'b1' }], result)).toBe(true);
            expect(validator.ValidateDeleteResult(entity, [{ _result_id: 'a1' }], { Message: '' })).toBe(false);
            expect(validator.ValidateDeleteResult(entity, [{ TagAID: 'a1', TagBID: 'wrong' }], result)).toBe(false);
        });
    });

    describe('JSON-arg CRUD payload (wide entities)', () => {
        // After the rev 4 refactor, the JSON-arg branch lives in
        // `RenderSaveCallBinding`. We exercise it by forcing `UseJsonArgShape`
        // to true via a spy and calling the protected hook directly. The
        // dispatch through `UseJsonArgShape` thresholds is covered by codegen
        // tests + the existing crudSprocFieldRules unit tests.
        type WithSaveHook = {
            RenderSaveCallBinding(
                entity: { EntityInfo: { Name: string; Fields: unknown[] } },
                fieldValueMap: Map<unknown, unknown>,
                isUpdate: boolean,
                spName: string,
            ): { kind: string; callArgsSQL: string; values: unknown[] };
            UseJsonArgShape(entityInfo: unknown, sprocType: string): boolean;
        };

        function field(name: string, type = 'nvarchar'): { Name: string; CodeName: string; Type: string; NeedsClearCompanion: boolean } {
            return { Name: name, CodeName: name, Type: type, NeedsClearCompanion: false };
        }

        function mockEntity(): { EntityInfo: { Name: string; Fields: unknown[]; SchemaName: string } } {
            return { EntityInfo: { Name: 'WideEntity', SchemaName: '__mj', Fields: [] } };
        }

        function callRenderJsonArg(provider: PostgreSQLDataProvider, map: Map<unknown, unknown>): { values: [string] } {
            const hook = provider as unknown as WithSaveHook;
            const originalUseJsonArg = hook.UseJsonArgShape.bind(provider);
            hook.UseJsonArgShape = () => true;
            try {
                const binding = hook.RenderSaveCallBinding(mockEntity(), map, false, 'spCreateWideEntity');
                expect(binding.kind).toBe('pg-json-arg');
                expect(binding.callArgsSQL).toBe('p_data => $1::jsonb');
                return binding as unknown as { values: [string] };
            } finally {
                hook.UseJsonArgShape = originalUseJsonArg;
            }
        }

        it('serializes a payload with all field values into a single JSONB placeholder', () => {
            const map = new Map<unknown, unknown>([
                [field('ID'), 'abc-123'],
                [field('Name'), 'Test'],
                [field('LockToken'), null],
                [field('RetryCount', 'int'), 3],
            ]);
            const result = callRenderJsonArg(provider, map);
            expect(result.values).toHaveLength(1);
            const parsed = JSON.parse(result.values[0]) as Record<string, unknown>;
            expect(parsed).toEqual({
                ID: 'abc-123',
                Name: 'Test',
                LockToken: null,
                RetryCount: 3,
            });
        });

        it('preserves explicit nulls so key-presence semantics can clear columns', () => {
            const map = new Map<unknown, unknown>([
                [field('ID'), 'abc'],
                [field('LockToken'), null],
            ]);
            const result = callRenderJsonArg(provider, map);
            const parsed = JSON.parse(result.values[0]) as Record<string, unknown>;
            expect(parsed).toHaveProperty('LockToken');
            expect(parsed.LockToken).toBeNull();
        });

        it('encodes binary fields as base64', () => {
            const buf = Buffer.from('hello world', 'utf8');
            const map = new Map<unknown, unknown>([
                [field('ID'), 'abc'],
                [field('Blob', 'varbinary(max)'), buf],
            ]);
            const result = callRenderJsonArg(provider, map);
            const parsed = JSON.parse(result.values[0]) as Record<string, unknown>;
            expect(parsed.Blob).toBe(buf.toString('base64'));
        });

        it('leaves null binary fields as null (no base64 encoding)', () => {
            const map = new Map<unknown, unknown>([
                [field('ID'), 'abc'],
                [field('Blob', 'varbinary'), null],
            ]);
            const result = callRenderJsonArg(provider, map);
            const parsed = JSON.parse(result.values[0]) as Record<string, unknown>;
            expect(parsed.Blob).toBeNull();
        });

        // Regression: the orchestrator (GenericDatabaseProvider.GenerateSaveSQL)
        // skips PK fields on UPDATE and expects the binding renderer to
        // tail-append them. Without this, JSON-arg sproc bodies raise
        // `RAISE EXCEPTION 'sp*: p_data must include "ID"'` against every
        // update on a wide entity. SQL Server's renderer already does this.
        it('tail-appends primary keys to the JSON payload on UPDATE', () => {
            const map = new Map<unknown, unknown>([
                [field('Status'), 'Failed'],
                [field('ErrorMessage'), 'boom'],
            ]);
            const hook = provider as unknown as WithSaveHook;
            const originalUseJsonArg = hook.UseJsonArgShape.bind(provider);
            hook.UseJsonArgShape = () => true;
            try {
                const entityWithPK = {
                    EntityInfo: { Name: 'WideEntity', SchemaName: '__mj', Fields: [] },
                    PrimaryKey: {
                        KeyValuePairs: [{ FieldName: 'ID', Value: 'pk-uuid-here' }],
                    },
                };
                const binding = hook.RenderSaveCallBinding(entityWithPK, map, true, 'spUpdateWideEntity');
                expect(binding.kind).toBe('pg-json-arg');
                const parsed = JSON.parse((binding.values as [string])[0]) as Record<string, unknown>;
                expect(parsed).toMatchObject({
                    Status: 'Failed',
                    ErrorMessage: 'boom',
                    ID: 'pk-uuid-here',
                });
            } finally {
                hook.UseJsonArgShape = originalUseJsonArg;
            }
        });

        // Same regression on the positional path. PG sprocs use named-arg
        // syntax (`p_id => $N`) — without tail-appending the PK arg, the
        // SP's `WHERE "ID" = p_id` matches nothing on update (or errors on
        // missing required arg, depending on default-clause shape).
        it('tail-appends primary keys to positional named args on UPDATE', () => {
            const map = new Map<unknown, unknown>([
                [field('Status'), 'Failed'],
            ]);
            const hook = provider as unknown as WithSaveHook;
            const originalUseJsonArg = hook.UseJsonArgShape.bind(provider);
            hook.UseJsonArgShape = () => false;
            try {
                const entityWithPK = {
                    EntityInfo: { Name: 'NarrowEntity', SchemaName: '__mj', Fields: [] },
                    PrimaryKey: {
                        KeyValuePairs: [{ FieldName: 'ID', Value: 'pk-uuid-here' }],
                    },
                };
                const binding = hook.RenderSaveCallBinding(entityWithPK, map, true, 'spUpdateNarrowEntity');
                expect(binding.kind).toBe('pg-positional');
                expect(binding.callArgsSQL).toContain('p_id => $');
                expect(binding.values).toContain('pk-uuid-here');
            } finally {
                hook.UseJsonArgShape = originalUseJsonArg;
            }
        });
    });

    describe('RenderLockedRowReadSQL & CheckUpdateConcurrency', () => {
        interface ProviderWithConcurrencyHooks {
            RenderLockedRowReadSQL(
                entityInfo: EntityInfo,
                pkWhereClause: string,
                columns: string[],
            ): string | null;
            CheckUpdateConcurrency(
                entity: BaseEntity,
                user: UserInfo,
                options: EntitySaveOptions,
                entityResult: BaseEntityResult,
            ): Promise<boolean>;
            PrepareQueuedUpdateConcurrencyCheck(
                entity: BaseEntity,
                user: UserInfo,
                options: EntitySaveOptions,
                entityResult: BaseEntityResult,
            ): (() => Promise<boolean>) | null;
            ExecuteSQL: PostgreSQLDataProvider['ExecuteSQL'];
            PostProcessRows: (
                rows: Record<string, unknown>[],
                entityInfo: EntityInfo,
                user: UserInfo,
            ) => Promise<Record<string, unknown>[]>;
        }

        it('emits SELECT ... FROM "schema"."BaseTable" WHERE ... FOR UPDATE', () => {
            const hooks = provider as unknown as ProviderWithConcurrencyHooks;
            const info = {
                SchemaName: '__mj',
                BaseTable: 'EntityField',
                BaseView: 'vwEntityFields',
            } as unknown as EntityInfo;

            const sql = hooks.RenderLockedRowReadSQL(info, '"ID"=\'f-001\'', ['Name', 'DisplayName']);
            expect(sql).toBe(
                'SELECT "Name", "DisplayName" FROM "__mj"."EntityField" WHERE "ID"=\'f-001\' FOR UPDATE',
            );
            expect(hooks.RenderLockedRowReadSQL(info, '', ['Name'])).toBeNull();
            expect(hooks.RenderLockedRowReadSQL(info, '"ID"=\'f-001\'', [])).toBeNull();
        });

        it('checks concurrency under FOR UPDATE lock and rejects conflicting edits in enforce mode', async () => {
            const hooks = provider as unknown as ProviderWithConcurrencyHooks;
            const entityInfo = new EntityInfo({
                ID: 'E0000000-0000-0000-0000-000000000001',
                Name: 'Widgets',
                Status: 'Active',
                SchemaName: 'public',
                BaseTable: 'Widget',
                BaseTableCodeName: 'Widget',
                BaseView: 'vwWidgets',
                AllowCreateAPI: true,
                AllowUpdateAPI: true,
                AllowDeleteAPI: true,
                spCreateGenerated: true,
                spUpdateGenerated: true,
                TrackRecordChanges: false,
                CascadeDeletes: false,
                VirtualEntity: false,
                AllowMultipleSubtypes: false,
                EntityFields: [
                    {
                        ID: 'F1',
                        EntityID: 'E0000000-0000-0000-0000-000000000001',
                        Sequence: 1,
                        Name: 'ID',
                        Type: 'uuid',
                        Length: 16,
                        Precision: 0,
                        Scale: 0,
                        AllowsNull: false,
                        DefaultValue: null,
                        AutoIncrement: false,
                        IsVirtual: false,
                        IsPrimaryKey: true,
                        IsUnique: true,
                        AllowUpdateAPI: false,
                        IsComputed: false,
                        Status: 'Active',
                    },
                    {
                        ID: 'F2',
                        EntityID: 'E0000000-0000-0000-0000-000000000001',
                        Sequence: 2,
                        Name: 'Name',
                        Type: 'varchar',
                        Length: 200,
                        Precision: 0,
                        Scale: 0,
                        AllowsNull: false,
                        DefaultValue: null,
                        AutoIncrement: false,
                        IsVirtual: false,
                        IsPrimaryKey: false,
                        IsUnique: false,
                        AllowUpdateAPI: true,
                        IsComputed: false,
                        Status: 'Active',
                    },
                ],
                EntityPermissions: [],
            });

            class PgTestEntity extends BaseEntity {}
            const entity = new PgTestEntity(entityInfo);
            const testUser = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
            entity.ContextCurrentUser = testUser;
            entity.SetMany({ ID: 'a1b2c3d4-0000-4000-8000-000000000001', Name: 'Initial Name' }, false, true, true);
            entity.Set('Name', 'Caller New Name');

            const executedCalls: Array<{ sql: string; params: unknown[] | undefined }> = [];
            vi.spyOn(hooks, 'ExecuteSQL').mockImplementation(async (sql: string, params?: unknown[]) => {
                executedCalls.push({ sql, params });
                return [{ Name: 'Concurrent DB Name' }] as never;
            });
            vi.spyOn(hooks, 'PostProcessRows').mockImplementation(async (rows) => rows);

            const opts = new EntitySaveOptions();
            opts.ConcurrencyCheck = 'enforce';
            const result = new BaseEntityResult();
            const ok = await hooks.CheckUpdateConcurrency(entity, testUser, opts, result);

            expect(ok).toBe(false);
            expect(result.ConcurrencyConflict).toEqual({ ConflictingFields: ['Name'] });
            expect(executedCalls).toHaveLength(1);
            expect(executedCalls[0].sql).toBe(`SELECT "Name" FROM "public"."Widget" WHERE "ID"=$1::UUID FOR UPDATE`);
            expect(executedCalls[0].params).toHaveLength(1);
            expect(executedCalls[0].params![0]).toBeInstanceOf(TypedQueryParameter);
            expect((executedCalls[0].params![0] as TypedQueryParameter).Value).toBe('a1b2c3d4-0000-4000-8000-000000000001');
        });

        it('prepares a queued-update check only when checking is on, capturing the values at queue time', async () => {
            const hooks = provider as unknown as ProviderWithConcurrencyHooks;
            const entityInfo = new EntityInfo({
                ID: 'E0000000-0000-0000-0000-000000000002',
                Name: 'Widgets',
                Status: 'Active',
                SchemaName: 'public',
                BaseTable: 'Widget',
                BaseTableCodeName: 'Widget',
                BaseView: 'vwWidgets',
                AllowUpdateAPI: true,
                EntityFields: [
                    { ID: 'F1', EntityID: 'E0000000-0000-0000-0000-000000000002', Sequence: 1, Name: 'ID', Type: 'uuid', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true, AllowUpdateAPI: false, Status: 'Active' },
                    { ID: 'F2', EntityID: 'E0000000-0000-0000-0000-000000000002', Sequence: 2, Name: 'Name', Type: 'varchar', Length: 200, AllowsNull: false, IsPrimaryKey: false, AllowUpdateAPI: true, Status: 'Active' },
                    { ID: 'F3', EntityID: 'E0000000-0000-0000-0000-000000000002', Sequence: 3, Name: 'Notes', Type: 'varchar', Length: 200, AllowsNull: true, IsPrimaryKey: false, AllowUpdateAPI: true, Status: 'Active' },
                ],
                EntityPermissions: [],
            });
            class PgQueuedEntity extends BaseEntity {}
            const entity = new PgQueuedEntity(entityInfo);
            const testUser = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
            entity.ContextCurrentUser = testUser;
            entity.SetMany({ ID: 'a1b2c3d4-0000-4000-8000-000000000001', Name: 'Initial Name', Notes: null }, false, true, true);
            entity.Set('Name', 'Caller New Name');

            const executedCalls: Array<{ sql: string; params: unknown[] | undefined }> = [];
            vi.spyOn(hooks, 'ExecuteSQL').mockImplementation(async (sql: string, params?: unknown[]) => {
                executedCalls.push({ sql, params });
                return [{ Name: 'Concurrent DB Name' }] as never;
            });
            vi.spyOn(hooks, 'PostProcessRows').mockImplementation(async (rows) => rows);

            expect(hooks.PrepareQueuedUpdateConcurrencyCheck(entity, testUser, new EntitySaveOptions(), new BaseEntityResult())).toBeNull();

            const opts = new EntitySaveOptions();
            opts.ConcurrencyCheck = 'enforce';
            const result = new BaseEntityResult();
            const check = hooks.PrepareQueuedUpdateConcurrencyCheck(entity, testUser, opts, result);
            expect(check).not.toBeNull();
            expect(executedCalls).toEqual([]);

            entity.Set('Notes', 'edited after queueing');
            expect(await check!()).toBe(false);
            expect(result.ConcurrencyConflict).toEqual({ ConflictingFields: ['Name'] });
            expect(executedCalls).toHaveLength(1);
            expect(executedCalls[0].sql).toBe(`SELECT "Name" FROM "public"."Widget" WHERE "ID"=$1::UUID FOR UPDATE`);
            expect(executedCalls[0].params).toHaveLength(1);
            expect((executedCalls[0].params![0] as TypedQueryParameter).Value).toBe('a1b2c3d4-0000-4000-8000-000000000001');
        });

        it('defaults ConcurrencyCheck to "off" and DeltaUpdates to true on a fresh PostgreSQLDataProvider instance', () => {
            const freshPg = new PostgreSQLDataProvider();
            expect(freshPg.ConcurrencyCheck).toBe('off');
            expect(freshPg.DeltaUpdates).toBe(true);
        });
    });
});
