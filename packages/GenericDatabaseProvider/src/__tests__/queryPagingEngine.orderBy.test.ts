import { describe, it, expect } from 'vitest';
import { QueryPagingEngine } from '../queryPagingEngine';
import { RenderPipeline } from '../renderPipeline';

describe('QueryPagingEngine — OrderBy (uniform derived-table wrapping, MJ#8310)', () => {
    describe('Amith Msg 209 regression: JOIN with shared column names (ID, Name)', () => {
        const joinSQL =
            'SELECT a.ID, a.Name, b.Name AS CategoryName ' +
            'FROM vwAccounts a JOIN vwCategories b ON a.CategoryID = b.ID ' +
            'ORDER BY a.Name';

        it('wraps SQL Server JOIN in __mj_sorted, strips inner ORDER BY, and quotes outer OrderBy', () => {
            const sql = QueryPagingEngine.WrapWithOrderBy(
                joinSQL,
                [{ Field: 'ID', Direction: 'DESC' }],
                'sqlserver',
            );
            expect(sql).toMatch(/^SELECT \* FROM \(\n/);
            expect(sql).toContain(') AS [__mj_sorted]\nORDER BY [ID] DESC');
            expect(sql).not.toMatch(/ORDER BY a\.Name/i);
        });

        it('wraps PostgreSQL JOIN in "__mj_sorted" with double-quoted identifiers and strips inner ORDER BY', () => {
            const sql = QueryPagingEngine.WrapWithOrderBy(
                joinSQL,
                [{ Field: 'ID', Direction: 'DESC' }],
                'postgresql',
            );
            expect(sql).toMatch(/^SELECT \* FROM \(\n/);
            expect(sql).toContain(') AS "__mj_sorted"\nORDER BY "ID" DESC');
            expect(sql).not.toMatch(/ORDER BY a\.Name/i);
        });

        it('combines OrderBy + Paging in ONE derived table (never double-wrapped) on SQL Server & PostgreSQL', () => {
            const ss = QueryPagingEngine.WrapWithPaging(
                joinSQL,
                20,
                10,
                'sqlserver',
                [
                    { Field: 'CategoryName', Direction: 'ASC' },
                    { Field: 'ID', Direction: 'DESC' },
                ],
            );
            expect((ss.DataSQL.match(/SELECT \* FROM \(/g) ?? []).length).toBe(1);
            expect(ss.DataSQL).toContain(') AS [__mj_sorted]\nORDER BY [CategoryName] ASC, [ID] DESC\nOFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY');
            expect(ss.DataSQL).not.toMatch(/ORDER BY a\.Name/i);
            expect(ss.CountSQL).toContain('COUNT(*) AS TotalRowCount');

            const pg = QueryPagingEngine.WrapWithPaging(
                joinSQL,
                20,
                10,
                'postgresql',
                [{ Field: 'ID', Direction: 'ASC' }],
            );
            expect((pg.DataSQL.match(/SELECT \* FROM \(/g) ?? []).length).toBe(1);
            expect(pg.DataSQL).toContain(') AS "__mj_sorted"\nORDER BY "ID" ASC\nLIMIT 10 OFFSET 20');
            expect(pg.DataSQL).not.toMatch(/ORDER BY a\.Name/i);
        });
    });

    describe('All SQL shapes across SQL Server and PostgreSQL', () => {
        it('handles plain SELECT without ORDER BY, SELECT DISTINCT, GROUP BY/HAVING, and window functions', () => {
            const shapes = [
                'SELECT ID, Name FROM vwMembers',
                'SELECT DISTINCT Status, Region FROM vwOrders ORDER BY Status',
                'SELECT Region, COUNT(*) AS Cnt FROM vwOrders GROUP BY Region HAVING COUNT(*) > 5 ORDER BY Cnt DESC',
                'SELECT ID, ROW_NUMBER() OVER (PARTITION BY Region ORDER BY Amount DESC) AS Rn FROM vwOrders ORDER BY ID',
            ];
            for (const stmt of shapes) {
                for (const platform of ['sqlserver', 'postgresql'] as const) {
                    const wrapped = QueryPagingEngine.WrapWithOrderBy(
                        stmt,
                        [{ Field: 'Region', Direction: 'ASC' }],
                        platform,
                    );
                    const alias = platform === 'sqlserver' ? '[__mj_sorted]' : '"__mj_sorted"';
                    const col = platform === 'sqlserver' ? '[Region]' : '"Region"';
                    expect(wrapped).toContain(`) AS ${alias}\nORDER BY ${col} ASC`);
                    // Inner top-level ORDER BY stripped (window OVER (... ORDER BY ...) preserved!)
                    const innerMatch = wrapped.match(/SELECT \* FROM \(\n([\s\S]*)\n\) AS /);
                    expect(innerMatch).not.toBeNull();
                    expect(innerMatch![1]).not.toMatch(/\)\s*ORDER BY/i);
                    expect(innerMatch![1]).not.toMatch(/ORDER BY (Status|Cnt|ID)\b/i);
                }
            }
        });

        it('handles UNION / UNION ALL / INTERSECT / EXCEPT and strips trailing set-op ORDER BY', () => {
            const unionSQL = 'SELECT ID, Name FROM vwA UNION ALL SELECT ID, Name FROM vwB ORDER BY Name ASC';
            const ss = QueryPagingEngine.WrapWithOrderBy(unionSQL, [{ Field: 'ID', Direction: 'DESC' }], 'sqlserver');
            expect(ss).toContain('SELECT ID, Name FROM vwA UNION ALL SELECT ID, Name FROM vwB');
            expect(ss).not.toMatch(/ORDER BY Name ASC/i);
            expect(ss).toContain(') AS [__mj_sorted]\nORDER BY [ID] DESC');

            const pg = QueryPagingEngine.WrapWithPaging(unionSQL, 0, 25, 'postgresql', [{ Field: 'ID', Direction: 'DESC' }]);
            expect(pg.DataSQL).toContain(') AS "__mj_sorted"\nORDER BY "ID" DESC\nLIMIT 25 OFFSET 0');
        });

        it('hoists WITH and WITH RECURSIVE CTEs outside the derived table', () => {
            const cteSQL = 'WITH Active AS (SELECT ID, Name FROM vwMembers WHERE IsActive = 1) SELECT ID, Name FROM Active ORDER BY ID';
            const ss = QueryPagingEngine.WrapWithOrderBy(cteSQL, [{ Field: 'Name', Direction: 'DESC' }], 'sqlserver');
            expect(ss.startsWith('WITH Active AS (SELECT ID, Name FROM vwMembers WHERE IsActive = 1)')).toBe(true);
            expect(ss).toContain('SELECT * FROM (\nSELECT ID, Name FROM Active\n) AS [__mj_sorted]\nORDER BY [Name] DESC');

            const recSQL = 'WITH RECURSIVE Tree AS (SELECT ID, ParentID FROM vwNodes WHERE ParentID IS NULL UNION ALL SELECT n.ID, n.ParentID FROM vwNodes n JOIN Tree t ON n.ParentID = t.ID) SELECT ID FROM Tree';
            const pg = QueryPagingEngine.WrapWithPaging(recSQL, 10, 5, 'postgresql', [{ Field: 'ID', Direction: 'ASC' }]);
            expect(pg.DataSQL.startsWith('WITH RECURSIVE Tree AS')).toBe(true);
            expect(pg.DataSQL).toContain(') AS "__mj_sorted"\nORDER BY "ID" ASC\nLIMIT 5 OFFSET 10');
        });

        it('keeps trailing OPTION (...) on SQL Server and FOR UPDATE on PostgreSQL last', () => {
            const ssSQL = 'SELECT ID, Name FROM vwMembers ORDER BY ID OPTION (RECOMPILE)';
            const ss = QueryPagingEngine.WrapWithPaging(ssSQL, 0, 50, 'sqlserver', [{ Field: 'Name', Direction: 'ASC' }]);
            expect(ss.DataSQL).toContain(') AS [__mj_sorted]\nORDER BY [Name] ASC\nOFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY\nOPTION (RECOMPILE)');

            const pgSQL = 'SELECT "ID", "Name" FROM "vwMembers" ORDER BY "ID" FOR UPDATE';
            const pg = QueryPagingEngine.WrapWithPaging(pgSQL, 0, 50, 'postgresql', [{ Field: 'Name', Direction: 'DESC' }]);
            expect(pg.DataSQL).toContain(') AS "__mj_sorted"\nORDER BY "Name" DESC\nLIMIT 50 OFFSET 0\nFOR UPDATE');
        });

        it('preserves inner TOP / LIMIT / OFFSET…FETCH and its inner ORDER BY on capped queries', () => {
            const topSQL = 'SELECT TOP 100 ID, Name, CreatedAt FROM vwMembers ORDER BY CreatedAt DESC';
            const ss = QueryPagingEngine.WrapWithPaging(topSQL, 20, 10, 'sqlserver', [{ Field: 'Name', Direction: 'ASC' }]);
            // Inner TOP 100 + ORDER BY CreatedAt DESC stay intact; outer re-sorts & pages the capped 100 rows
            expect(ss.DataSQL).toContain('SELECT TOP 100 ID, Name, CreatedAt FROM vwMembers ORDER BY CreatedAt DESC');
            expect(ss.DataSQL).toContain(') AS [__mj_sorted]\nORDER BY [Name] ASC\nOFFSET 20 ROWS FETCH NEXT 10 ROWS ONLY');
            expect(ss.CountSQL).toContain('SELECT TOP 100 ID, Name, CreatedAt FROM vwMembers ORDER BY CreatedAt DESC');

            const pctSQL = 'SELECT TOP 10 PERCENT WITH TIES ID, Amount FROM vwOrders ORDER BY Amount DESC';
            const ssPct = QueryPagingEngine.WrapWithOrderBy(pctSQL, [{ Field: 'ID', Direction: 'ASC' }], 'sqlserver');
            expect(ssPct).toContain('SELECT TOP 10 PERCENT WITH TIES ID, Amount FROM vwOrders ORDER BY Amount DESC');
            expect(ssPct).toContain(') AS [__mj_sorted]\nORDER BY [ID] ASC');

            const pgLimitSQL = 'SELECT "ID", "Name" FROM "vwMembers" ORDER BY "CreatedAt" DESC LIMIT 50 OFFSET 5';
            const pg = QueryPagingEngine.WrapWithPaging(pgLimitSQL, 0, 10, 'postgresql', [{ Field: 'Name', Direction: 'ASC' }]);
            expect(pg.DataSQL).toContain('SELECT "ID", "Name" FROM "vwMembers" ORDER BY "CreatedAt" DESC LIMIT 50 OFFSET 5');
            expect(pg.DataSQL).toContain(') AS "__mj_sorted"\nORDER BY "Name" ASC\nLIMIT 10 OFFSET 0');
        });

        it('handles set operations with branch TOPs and own OFFSET…FETCH via derivedTableParts', () => {
            const branchSQL =
                'SELECT TOP 20 ID, Name FROM vwA UNION ALL SELECT TOP 20 ID, Name FROM vwB ' +
                'ORDER BY Name OFFSET 0 ROWS FETCH NEXT 15 ROWS ONLY';
            const ss = QueryPagingEngine.WrapWithOrderBy(branchSQL, [{ Field: 'ID', Direction: 'DESC' }], 'sqlserver');
            expect(ss).toContain(') AS [_mj_set]');
            expect(ss).toContain(') AS [__mj_sorted]\nORDER BY [ID] DESC');
        });

        it('wraps UNION with own OFFSET…FETCH (without branch TOPs) via _mj_set in both DataSQL and CountSQL', () => {
            const unionSQL =
                'SELECT ID, Name FROM T UNION ALL SELECT ID, Name FROM T ' +
                'ORDER BY Name OFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY';
            const sorted = QueryPagingEngine.WrapWithOrderBy(unionSQL, [{ Field: 'ID', Direction: 'ASC' }], 'sqlserver');
            expect(sorted).toContain('SELECT * FROM (\nSELECT ID, Name FROM T UNION ALL SELECT ID, Name FROM T\n) AS [_mj_set]\nORDER BY Name\nOFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY');
            expect(sorted).toContain(') AS [__mj_sorted]\nORDER BY [ID] ASC');

            const paged = QueryPagingEngine.WrapWithPaging(unionSQL, 0, 10, 'sqlserver', [{ Field: 'ID', Direction: 'ASC' }]);
            expect(paged.DataSQL).toContain(') AS [_mj_set]\nORDER BY Name\nOFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY');
            expect(paged.CountSQL).toContain(') AS [_mj_set]\nORDER BY (SELECT NULL)\nOFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY');
        });

        it('maps aliased UNION ORDER BY source columns to output aliases when wrapping with OrderBy', () => {
            const aliasedUnion =
                'SELECT ID AS X, Name FROM T UNION ALL SELECT ID, Name FROM T ' +
                'ORDER BY ID, Name OFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY';
            const sorted = QueryPagingEngine.WrapWithOrderBy(aliasedUnion, [{ Field: 'X', Direction: 'DESC' }], 'sqlserver');
            expect(sorted).toContain(
                'SELECT * FROM (\nSELECT ID AS X, Name FROM T UNION ALL SELECT ID, Name FROM T\n) AS [_mj_set]\nORDER BY X, Name\nOFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY',
            );
            expect(sorted).toContain(') AS [__mj_sorted]\nORDER BY [X] DESC');

            const paged = QueryPagingEngine.WrapWithPaging(aliasedUnion, 0, 500, 'sqlserver', [{ Field: 'Name', Direction: 'ASC' }]);
            expect(paged.DataSQL).toContain(') AS [_mj_set]\nORDER BY X, Name\nOFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY');
            expect(paged.DataSQL).toContain(') AS [__mj_sorted]\nORDER BY [Name] ASC\nOFFSET 0 ROWS FETCH NEXT 500 ROWS ONLY');
            expect(paged.CountSQL).toContain(') AS [_mj_set]\nORDER BY (SELECT NULL)\nOFFSET 1 ROWS FETCH NEXT 6 ROWS ONLY');
        });

        it('preserves PostgreSQL DISTINCT ON inner ORDER BY so row selection is unchanged under outer OrderBy', () => {
            const distinctOnSQL = 'SELECT DISTINCT ON (Cat) Cat, ID, Name FROM T ORDER BY Cat, ID DESC';
            const pg = QueryPagingEngine.WrapWithOrderBy(distinctOnSQL, [{ Field: 'Cat', Direction: 'ASC' }], 'postgresql');
            expect(pg).toContain('SELECT DISTINCT ON (Cat) Cat, ID, Name FROM T ORDER BY Cat, ID DESC');
            expect(pg).toContain(') AS "__mj_sorted"\nORDER BY "Cat" ASC');

            const pgPaged = QueryPagingEngine.WrapWithPaging(distinctOnSQL, 0, 5, 'postgresql', [{ Field: 'Name', Direction: 'DESC' }]);
            expect(pgPaged.DataSQL).toContain('SELECT DISTINCT ON (Cat) Cat, ID, Name FROM T ORDER BY Cat, ID DESC');
            expect(pgPaged.DataSQL).toContain(') AS "__mj_sorted"\nORDER BY "Name" DESC\nLIMIT 5 OFFSET 0');
        });

        it('refuses FOR JSON and FOR XML queries', () => {
            expect(() =>
                QueryPagingEngine.WrapWithOrderBy('SELECT ID FROM vwMembers FOR JSON PATH', [{ Field: 'ID', Direction: 'ASC' }], 'sqlserver'),
            ).toThrow(/FOR JSON.*cannot be sorted/i);
            expect(() =>
                QueryPagingEngine.WrapWithOrderBy('SELECT ID FROM vwMembers FOR XML PATH', [{ Field: 'ID', Direction: 'ASC' }], 'sqlserver'),
            ).toThrow(/FOR XML.*cannot be sorted/i);
        });

        it('is a no-op when OrderBy is omitted or empty', () => {
            const raw = 'SELECT ID, Name FROM vwMembers ORDER BY Name;';
            expect(QueryPagingEngine.WrapWithOrderBy(raw, undefined, 'sqlserver')).toBe('SELECT ID, Name FROM vwMembers ORDER BY Name');
            expect(QueryPagingEngine.WrapWithOrderBy(raw, [], 'sqlserver')).toBe('SELECT ID, Name FROM vwMembers ORDER BY Name');
        });

        it('safely escapes delimiter characters in identifiers and rejects invalid directions', () => {
            const ss = QueryPagingEngine.WrapWithOrderBy(
                'SELECT 1 AS [a]]b]',
                [{ Field: 'a]b', Direction: 'ASC' }],
                'sqlserver',
            );
            expect(ss).toContain('ORDER BY [a]]b] ASC');

            const pg = QueryPagingEngine.WrapWithOrderBy(
                'SELECT 1 AS "a""b"',
                [{ Field: 'a"b', Direction: 'DESC' }],
                'postgresql',
            );
            expect(pg).toContain('ORDER BY "a""b" DESC');

            expect(() =>
                QueryPagingEngine.WrapWithOrderBy(
                    'SELECT ID FROM vwMembers',
                    [{ Field: 'ID', Direction: 'ASC; DROP TABLE Users' as 'ASC' }],
                    'sqlserver',
                ),
            ).toThrow(/Direction.*must be 'ASC' or 'DESC'/);
            expect(() =>
                QueryPagingEngine.WrapWithOrderBy('SELECT ID FROM vwMembers', [{ Field: '  ', Direction: 'ASC' }], 'sqlserver'),
            ).toThrow(/non-empty Field/);
        });
    });

    describe('RenderPipeline.Run integration with OrderBy', () => {
        it('applies OrderBy before MaxRows so TOP/LIMIT caps the sorted outer query cleanly', () => {
            const ss = RenderPipeline.Run('SELECT a.ID, a.Name FROM vwA a JOIN vwB b ON a.BID = b.ID', {
                Platform: 'sqlserver',
                OrderBy: [{ Field: 'Name', Direction: 'DESC' }],
                MaxRows: 50,
            });
            expect(ss.FinalSQL).toMatch(/^SELECT TOP 50 \* FROM \(\n/);
            expect(ss.FinalSQL).toContain(') AS [__mj_sorted]\nORDER BY [Name] DESC');

            const pg = RenderPipeline.Run('SELECT a."ID", a."Name" FROM "vwA" a', {
                Platform: 'postgresql',
                OrderBy: [{ Field: 'Name', Direction: 'ASC' }],
                MaxRows: 50,
            });
            expect(pg.FinalSQL).toContain(') AS "__mj_sorted"\nORDER BY "Name" ASC\nLIMIT 50');
        });

        it('applies OrderBy + Paging in a single derived table without double wrapping', () => {
            const res = RenderPipeline.Run('SELECT ID, Name FROM vwA ORDER BY ID', {
                Platform: 'sqlserver',
                OrderBy: [{ Field: 'Name', Direction: 'ASC' }],
                Paging: { StartRow: 10, MaxRows: 25 },
            });
            expect((res.FinalSQL.match(/SELECT \* FROM \(/g) ?? []).length).toBe(1);
            expect(res.FinalSQL).toContain(') AS [__mj_sorted]\nORDER BY [Name] ASC\nOFFSET 10 ROWS FETCH NEXT 25 ROWS ONLY');
            expect(res.PagingResult?.CountSQL).toContain('TotalRowCount');
        });
    });
});
