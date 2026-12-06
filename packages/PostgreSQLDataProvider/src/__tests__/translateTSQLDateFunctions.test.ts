import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';
import { PostgreSQLProviderConfigData } from '../types.js';

const testHooks = vi.hoisted(() => {
    const logErrorSpy = vi.fn();
    const createDefaultPool = () => ({
        on: vi.fn(),
        connect: vi.fn().mockResolvedValue({ query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() }),
        query: vi.fn().mockResolvedValue({ rows: [] }),
        end: vi.fn().mockResolvedValue(undefined),
    });
    let nextPoolFactory: () => ReturnType<typeof createDefaultPool> = createDefaultPool;
    return {
        logErrorSpy,
        createDefaultPool,
        setPoolFactory: (fn: () => ReturnType<typeof createDefaultPool>) => {
            nextPoolFactory = fn;
        },
        makePool: () => nextPoolFactory(),
    };
});

// Mock pg so we can instantiate the provider without a real DB
vi.mock('pg', () => ({
    default: {
        Pool: vi.fn(function () {
            return testHooks.makePool();
        }),
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: (...args: Parameters<typeof actual.LogError>) => {
            testHooks.logErrorSpy(...args);
        },
    };
});

/**
 * Tests for translateTSQLDateFunctions — the runtime backstop that rewrites the
 * SQL Server date/time functions hand-written into ExtraFilter/OrderBy clauses
 * into PostgreSQL equivalents. PG has no GETUTCDATE/GETDATE/DATEADD and there is
 * no shim function, so without this an untranslated clause errors with
 * `function getutcdate() does not exist`.
 */
describe('PostgreSQLDataProvider.translateTSQLDateFunctions', () => {
    const provider = new PostgreSQLDataProvider();
    const t = (sql: string) => provider.translateTSQLDateFunctions(sql);

    describe('zero-arg now() variants', () => {
        it('translates GETUTCDATE()', () => {
            expect(t('ExpiresAt > GETUTCDATE()')).toBe("ExpiresAt > (NOW() AT TIME ZONE 'UTC')");
        });

        it('translates GETDATE()', () => {
            expect(t('ActiveAt <= GETDATE()')).toBe('ActiveAt <= CURRENT_TIMESTAMP');
        });

        it('translates SYSDATETIMEOFFSET()', () => {
            expect(t('x = SYSDATETIMEOFFSET()')).toBe('x = NOW()');
        });

        it('is case-insensitive and tolerates inner whitespace', () => {
            expect(t('getutcdate(  )')).toBe("(NOW() AT TIME ZONE 'UTC')");
        });

        it('does not touch a column whose name merely starts with the token (no parens)', () => {
            expect(t('GetdateColumn > 5')).toBe('GetdateColumn > 5');
        });
    });

    describe('DATEADD', () => {
        it('translates DATEADD(day, -7, GETUTCDATE())', () => {
            expect(t('StartedAt >= DATEADD(day, -7, GETUTCDATE())'))
                .toBe("StartedAt >= ((NOW() AT TIME ZONE 'UTC') + (-7) * INTERVAL '1 day')");
        });

        it('translates DATEADD with a non-literal numeric expression', () => {
            expect(t('Created < DATEADD(day, -30, GETUTCDATE())'))
                .toBe("Created < ((NOW() AT TIME ZONE 'UTC') + (-30) * INTERVAL '1 day')");
        });

        it('maps common datepart abbreviations', () => {
            expect(t('a > DATEADD(hh, -1, GETDATE())'))
                .toBe("a > (CURRENT_TIMESTAMP + (-1) * INTERVAL '1 hour')");
            expect(t('a > DATEADD(mm, 3, GETDATE())'))
                .toBe("a > (CURRENT_TIMESTAMP + (3) * INTERVAL '1 month')");
        });

        it('leaves an unknown datepart verbatim (provable-only — no guessing)', () => {
            // quarter has no direct PG INTERVAL unit -> left as-is
            expect(t('a > DATEADD(quarter, -1, GETDATE())'))
                .toBe('a > DATEADD(quarter, -1, CURRENT_TIMESTAMP)');
        });

        it('handles a nested DATEADD in the expression arg', () => {
            expect(t('DATEADD(day, 1, DATEADD(hour, 2, GETUTCDATE()))'))
                .toBe("(((NOW() AT TIME ZONE 'UTC') + (2) * INTERVAL '1 hour') + (1) * INTERVAL '1 day')");
        });
    });

    describe('safety', () => {
        it('returns empty/blank input unchanged', () => {
            expect(t('')).toBe('');
        });

        it('leaves a clause with no T-SQL date funcs unchanged', () => {
            expect(t("Status = 'Active' AND Name LIKE '%foo%'"))
                .toBe("Status = 'Active' AND Name LIKE '%foo%'");
        });

        it('does not corrupt single-quoted string literals containing commas/parens', () => {
            expect(t("Note = 'a, b (c)' AND t > GETUTCDATE()"))
                .toBe("Note = 'a, b (c)' AND t > (NOW() AT TIME ZONE 'UTC')");
        });

        it('does not translate function-like tokens inside single-quoted string literals', () => {
            expect(t("Note = 'JSON_VALUE(x, ''$.a'') AND CONVERT(VARCHAR(19), GETUTCDATE(), 126)'"))
                .toBe("Note = 'JSON_VALUE(x, ''$.a'') AND CONVERT(VARCHAR(19), GETUTCDATE(), 126)'");
        });

        it('tracks quote state in a single O(N) pass across many quoted literals and function calls (Finding 144)', () => {
            const chunks: string[] = [];
            for (let i = 0; i < 400; i++) {
                chunks.push(`'JSON_VALUE(x, ''$.a'') ''escaped'' GETUTCDATE()'`);
            }
            const sql = `Note IN (${chunks.join(', ')}) AND CreatedAt > GETUTCDATE()`;
            const started = performance.now();
            const translated = t(sql);
            expect(performance.now() - started).toBeLessThan(200);
            expect(translated).toContain(`'JSON_VALUE(x, ''$.a'') ''escaped'' GETUTCDATE()'`);
            expect(translated).toContain(`CreatedAt > (NOW() AT TIME ZONE 'UTC')`);
        });
    });

    describe('ISJSON and JSON_VALUE (real PostgreSQL JSONB parse, zero regex, no version branch — Finding 170)', () => {
        it('leaves ServerMajorVersion as null when unprobed (unknown is never coerced to 14)', () => {
            const unprobed = new PostgreSQLDataProvider();
            expect(unprobed.ServerVersionNum).toBeNull();
            expect(unprobed.ServerMajorVersion).toBeNull();
        });

        it('translates ISJSON using pg_input_is_valid unconditionally', () => {
            const out = t(`ISJSON("Configuration") = 1`);
            expect(out).toBe(
                `(CASE WHEN ("Configuration") IS NULL THEN NULL WHEN pg_input_is_valid(("Configuration")::text, 'jsonb') AND left(btrim(("Configuration")::text), 1) IN ('{', '[') THEN 1 ELSE 0 END) = 1`,
            );
        });

        it('translates single-level and nested JSON_VALUE with pre-cast pg_input_is_valid and scalar-only jsonb_typeof guards for both columns and literals (Findings 170, 182 & 187)', () => {
            const safeCfg = `(CASE WHEN pg_input_is_valid(("Configuration")::text, 'jsonb') AND left(btrim(("Configuration")::text), 1) IN ('{', '[') THEN ("Configuration")::text ELSE NULL END)::jsonb`;
            expect(t(`JSON_VALUE("Configuration", '$.Enabled') = 'true'`)).toBe(
                `(CASE WHEN jsonb_typeof((${safeCfg} #> ARRAY['Enabled'])) IN ('object', 'array', 'null') THEN NULL ELSE (${safeCfg} #>> ARRAY['Enabled']) END) = 'true'`,
            );
            expect(t(`JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') = 'true'`)).toBe(
                `(CASE WHEN jsonb_typeof((${safeCfg} #> ARRAY['GraphOverlay', 'Enabled'])) IN ('object', 'array', 'null') THEN NULL ELSE (${safeCfg} #>> ARRAY['GraphOverlay', 'Enabled']) END) = 'true'`,
            );
            // Finding 187: malformed literal operand must NEVER emit bare ('{oops')::jsonb (which crashes PG at plan time)
            const litOut = t(`JSON_VALUE('{oops', '$.a') IS NULL`);
            expect(litOut).not.toContain(`('{oops')::jsonb`);
            expect(litOut).toContain(`(CASE WHEN pg_input_is_valid(('{oops')::text, 'jsonb') AND left(btrim(('{oops')::text), 1) IN ('{', '[') THEN ('{oops')::text ELSE NULL END)::jsonb`);
        });

        it('guards both CASE WHEN ISJSON and unguarded AND ISJSON/JSON_VALUE shapes with internal pg_input_is_valid, jsonb_typeof, and zero regex (Finding 182 & 187)', () => {
            const caseOut = t(
                `CASE WHEN ISJSON("Configuration") = 1 THEN JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') ELSE NULL END = 'true'`,
            );
            expect(caseOut).not.toMatch(/\b(ISJSON|JSON_VALUE)\b/i);
            expect(caseOut).not.toContain('regexp_match');
            expect(caseOut).toContain(`pg_input_is_valid(("Configuration")::text, 'jsonb')`);
            expect(caseOut).toContain(`::jsonb #> ARRAY['GraphOverlay', 'Enabled'])) IN ('object', 'array', 'null')`);
            expect(caseOut).toContain(`#>> ARRAY['GraphOverlay', 'Enabled']`);

            const andOut = t(
                `ISJSON("Configuration") = 1 AND JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') = 'true'`,
            );
            expect(andOut).not.toMatch(/\b(ISJSON|JSON_VALUE)\b/i);
            expect(andOut.match(/pg_input_is_valid\(\("Configuration"\)::text, 'jsonb'\)/g)).toHaveLength(3);
            const autoQuotedAnd = provider.AutoQuoteIdentifiers(`SELECT "ID" FROM __mj."vwContentSources" WHERE ${andOut}`);
            expect(autoQuotedAnd).not.toContain('"pg_input_is_valid"');
            expect(autoQuotedAnd).not.toContain('"jsonb_typeof"');
            expect(autoQuotedAnd).not.toContain('"btrim"');
            expect(autoQuotedAnd).not.toContain('"left"');
            expect(autoQuotedAnd).not.toContain('"ARRAY"');
        });

        it('leaves complex unsupported JSON paths verbatim', () => {
            expect(t(`JSON_VALUE("Configuration", '$.items[0].name') = 'x'`))
                .toBe(`JSON_VALUE("Configuration", '$.items[0].name') = 'x'`);
        });

        it('ignores ISJSON inside single-quoted string literals', () => {
            expect(t(`Note = 'ISJSON(x) = 1' AND ISJSON("Cfg") = 1`))
                .toContain(`Note = 'ISJSON(x) = 1' AND (CASE WHEN ("Cfg") IS NULL`);
        });
    });

    describe('CONVERT ISO-8601 UTC (PostgreSQL 14+ compatible)', () => {
        it('translates CONVERT(VARCHAR(19), GETUTCDATE(), 126) to to_char without milliseconds', () => {
            expect(t('CONVERT(VARCHAR(19), GETUTCDATE(), 126)'))
                .toBe(`to_char(((NOW() AT TIME ZONE 'UTC')), 'YYYY-MM-DD"T"HH24:MI:SS')`);
        });

        it('translates CONVERT(VARCHAR(30), GETUTCDATE(), 127) to to_char with Z suffix', () => {
            expect(t('CONVERT(VARCHAR(30), GETUTCDATE(), 127)'))
                .toBe(`to_char(((NOW() AT TIME ZONE 'UTC')), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
        });

        it('leaves non-126/127 CONVERT styles verbatim', () => {
            expect(t('CONVERT(VARCHAR(10), GETUTCDATE(), 101)'))
                .toBe(`CONVERT(VARCHAR(10), (NOW() AT TIME ZONE 'UTC'), 101)`);
            expect(t('CONVERT(INT, x)')).toBe('CONVERT(INT, x)');
        });
    });

    describe('combined Content Pipeline — Graph ScopeFilter', () => {
        const rawFilter =
            `(SegmentationStatus = 'Complete') AND (EmbeddingStatus = 'Complete') AND (DeleteStatus IS NULL)` +
            ` AND ContentSourceID IN (SELECT [ID] FROM [__mj].[ContentSource] WHERE CASE WHEN ISJSON([Configuration]) = 1 THEN JSON_VALUE([Configuration], '$.GraphOverlay.Enabled') ELSE NULL END = 'true')` +
            ` AND ID NOT IN (SELECT a.[ContentItemID] FROM [__mj].[ContentItemAttribute] a` +
            ` INNER JOIN [__mj].[ContentItem] ci ON ci.[ID] = a.[ContentItemID]` +
            ` INNER JOIN [__mj].[ContentSource] cs ON cs.[ID] = ci.[ContentSourceID]` +
            ` WHERE a.[Name] = 'GraphOverlay:State' AND a.[Value] IN ('Complete', 'Fatal', 'Skipped')` +
            ` AND a.[__mj_UpdatedAt] >= ci.[__mj_UpdatedAt]` +
            ` AND (a.[__mj_UpdatedAt] >= cs.[__mj_UpdatedAt] OR (EXISTS (SELECT 1 FROM [__mj].[ContentItemAttribute] a_cfg WHERE a_cfg.[ContentItemID] = a.[ContentItemID] AND a_cfg.[Name] = 'GraphOverlay:SourceConfiguration' AND a_cfg.[Value] = COALESCE(cs.[Configuration], '')) AND EXISTS (SELECT 1 FROM [__mj].[ContentItemAttribute] a_gid WHERE a_gid.[ContentItemID] = a.[ContentItemID] AND a_gid.[Name] = 'GraphOverlay:SourceGraphID' AND LOWER(a_gid.[Value]) = LOWER(COALESCE(CAST(cs.[GraphID] AS VARCHAR(36)), '')))))` +
            ` AND NOT EXISTS (SELECT 1 FROM [__mj].[AIPrompt] p WHERE (p.[Name] IN ('Graph Concept Extraction', 'Graph Concept Resolution', 'Canon Embedding') OR p.[Name] = CASE WHEN ISJSON(cs.[Configuration]) = 1 THEN JSON_VALUE(cs.[Configuration], '$.GraphOverlay.ExtractionPromptName') ELSE NULL END) AND p.[__mj_UpdatedAt] > a.[__mj_UpdatedAt])` +
            ` AND NOT EXISTS (SELECT 1 FROM [__mj].[TemplateContent] tc INNER JOIN [__mj].[AIPrompt] p ON p.[TemplateID] = tc.[TemplateID] WHERE (p.[Name] IN ('Graph Concept Extraction', 'Graph Concept Resolution', 'Canon Embedding') OR p.[Name] = CASE WHEN ISJSON(cs.[Configuration]) = 1 THEN JSON_VALUE(cs.[Configuration], '$.GraphOverlay.ExtractionPromptName') ELSE NULL END) AND tc.[__mj_UpdatedAt] > a.[__mj_UpdatedAt])` +
            ` AND NOT EXISTS (SELECT 1 FROM [__mj].[AIPromptModel] pm INNER JOIN [__mj].[AIPrompt] p ON p.[ID] = pm.[PromptID] WHERE (p.[Name] IN ('Graph Concept Extraction', 'Graph Concept Resolution', 'Canon Embedding') OR p.[Name] = CASE WHEN ISJSON(cs.[Configuration]) = 1 THEN JSON_VALUE(cs.[Configuration], '$.GraphOverlay.ExtractionPromptName') ELSE NULL END) AND pm.[__mj_UpdatedAt] > a.[__mj_UpdatedAt])` +
            ` AND NOT EXISTS (SELECT 1 FROM [__mj].[AIConfiguration] ac WHERE LOWER(CAST(ac.[ID] AS VARCHAR(36))) = LOWER(CASE WHEN ISJSON(cs.[Configuration]) = 1 THEN JSON_VALUE(cs.[Configuration], '$.GraphOverlay.AIConfigurationID') ELSE NULL END) AND ac.[__mj_UpdatedAt] > a.[__mj_UpdatedAt])` +
            ` AND NOT EXISTS (SELECT 1 FROM [__mj].[ApplicationSetting] s WHERE (s.[Name] LIKE 'canon.vector.%' OR s.[Name] IN ('canon.embedding.promptName', 'canon.embedding.vectorIndexId')) AND s.[__mj_UpdatedAt] > a.[__mj_UpdatedAt])` +
            ` AND NOT EXISTS (SELECT 1 FROM [__mj].[VectorIndex] vi INNER JOIN [__mj].[ApplicationSetting] s_vi ON s_vi.[Name] = 'canon.embedding.vectorIndexId' AND LOWER(CAST(vi.[ID] AS VARCHAR(36))) = LOWER(COALESCE(s_vi.[Value], '')) WHERE vi.[__mj_UpdatedAt] > a.[__mj_UpdatedAt]))` +
            ` AND ID NOT IN (SELECT [ContentItemID] FROM [__mj].[ContentItemAttribute]` +
            ` WHERE [Name] = 'GraphOverlay:RetryNotBefore' AND [Value] LIKE '____-__-__T__:__:__%'` +
            ` AND LEFT([Value], 19) > CONVERT(VARCHAR(19), GETUTCDATE(), 126) AND LEFT([Value], 19) <= '9999-12-31T23:59:59')`;

        it('translates the full ScopeFilter cleanly using pg_input_is_valid, plain ::jsonb, and zero TRY_CAST or regex', () => {
            const bracketQuoted = rawFilter.replace(/\[(\w[\w\s]*)\]/g, '"$1"');
            const translated = provider.TranslateTSQLDateFunctions(bracketQuoted);
            expect(translated).not.toMatch(/\b(ISJSON|JSON_VALUE|TRY_CAST|CONVERT|GETUTCDATE)\b/i);
            expect(translated).not.toContain('regexp_match');
            expect(translated).toContain(`pg_input_is_valid(("Configuration")::text, 'jsonb')`);
            expect(translated).toContain(`#>> ARRAY['GraphOverlay', 'Enabled']`);
            expect(translated).toContain(`#>> ARRAY['GraphOverlay', 'ExtractionPromptName']`);
            expect(translated).toContain(`#>> ARRAY['GraphOverlay', 'AIConfigurationID']`);
            expect(translated).toContain(`to_char(((NOW() AT TIME ZONE 'UTC')), 'YYYY-MM-DD"T"HH24:MI:SS')`);

            const autoQuoted = provider.AutoQuoteIdentifiers(`SELECT "ID" FROM __mj."vwContentItems" WHERE ${translated}`);
            expect(autoQuoted).not.toContain('"ARRAY"');
            expect(autoQuoted).not.toContain('"CAST"');
            expect(autoQuoted).not.toContain('"to_char"');
            expect(autoQuoted).not.toContain('"pg_input_is_valid"');
            expect(autoQuoted).not.toContain('"jsonb_typeof"');
            expect(autoQuoted).toContain(`ARRAY['GraphOverlay', 'Enabled']`);
        });
    });

    describe('detectServerVersion memoization (Finding 180)', () => {
        beforeEach(() => {
            testHooks.logErrorSpy.mockClear();
            testHooks.setPoolFactory(testHooks.createDefaultPool);
            vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(true);
        });

        it('attempts and logs a failed SHOW server_version_num probe at most once across repeated Config(), ConfigWithSharedPool(), and per-target providers', async () => {
            const poolQuery = vi.fn(async (sql: string) => {
                if (sql === 'SHOW server_version_num') {
                    throw new Error('permission denied for SHOW server_version_num');
                }
                return { rows: [] };
            });
            testHooks.setPoolFactory(() => ({
                on: vi.fn(),
                connect: vi.fn().mockResolvedValue({ query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() }),
                query: poolQuery,
                end: vi.fn().mockResolvedValue(undefined),
            }));

            const cfg = new PostgreSQLProviderConfigData(
                { Host: 'pg-probe-fail-host', Port: 5432, Database: 'probe_fail_db', User: 'u', Password: 'p' },
                '__mj',
                0,
                undefined,
                undefined,
                false,
            );

            const primary = new PostgreSQLDataProvider();
            expect(await primary.Config(cfg)).toBe(true);
            expect(primary.ServerVersionNum).toBeNull();
            expect(primary.ServerMajorVersion).toBeNull();
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).toHaveBeenCalledTimes(1);

            // Repeated Config() refresh on the same provider must NOT re-probe or spam LogError
            expect(await primary.Config(cfg)).toBe(true);
            expect(primary.ServerVersionNum).toBeNull();
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).toHaveBeenCalledTimes(1);

            // Per-request provider sharing the same pool must NOT re-probe or spam LogError
            const perRequest = new PostgreSQLDataProvider();
            expect(await perRequest.ConfigWithSharedPool(cfg, primary.DatabaseConnection)).toBe(true);
            expect(perRequest.ServerVersionNum).toBeNull();
            expect(perRequest.ServerMajorVersion).toBeNull();
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).toHaveBeenCalledTimes(1);

            // Independent provider connecting to the same host:port:database must NOT re-probe or spam LogError
            const secondProvider = new PostgreSQLDataProvider();
            expect(await secondProvider.Config(cfg)).toBe(true);
            expect(secondProvider.ServerVersionNum).toBeNull();
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).toHaveBeenCalledTimes(1);
        });

        it('memoizes unexpected non-numeric server_version_num responses without spamming LogError', async () => {
            const poolQuery = vi.fn().mockResolvedValue({ rows: [{ server_version_num: 'not-a-number' }] });
            testHooks.setPoolFactory(() => ({
                on: vi.fn(),
                connect: vi.fn().mockResolvedValue({ query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() }),
                query: poolQuery,
                end: vi.fn().mockResolvedValue(undefined),
            }));

            const cfg = new PostgreSQLProviderConfigData(
                { Host: 'pg-probe-bad-val-host', Port: 5432, Database: 'probe_bad_val_db', User: 'u', Password: 'p' },
                '__mj',
                0,
                undefined,
                undefined,
                false,
            );

            const p1 = new PostgreSQLDataProvider();
            expect(await p1.Config(cfg)).toBe(true);
            expect(p1.ServerVersionNum).toBeNull();
            expect(p1.ServerMajorVersion).toBeNull();
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).toHaveBeenCalledTimes(1);

            expect(await p1.Config(cfg)).toBe(true);
            const p2 = new PostgreSQLDataProvider();
            expect(await p2.ConfigWithSharedPool(cfg, p1.DatabaseConnection)).toBe(true);
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).toHaveBeenCalledTimes(1);
        });

        it('memoizes a successful SHOW server_version_num across Config() and ConfigWithSharedPool()', async () => {
            const poolQuery = vi.fn().mockResolvedValue({ rows: [{ server_version_num: '160004' }] });
            testHooks.setPoolFactory(() => ({
                on: vi.fn(),
                connect: vi.fn().mockResolvedValue({ query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() }),
                query: poolQuery,
                end: vi.fn().mockResolvedValue(undefined),
            }));

            const cfg = new PostgreSQLProviderConfigData(
                { Host: 'pg-probe-ok-host', Port: 5432, Database: 'probe_ok_db', User: 'u', Password: 'p' },
                '__mj',
                0,
                undefined,
                undefined,
                false,
            );

            const p1 = new PostgreSQLDataProvider();
            expect(await p1.Config(cfg)).toBe(true);
            expect(p1.ServerVersionNum).toBe(160004);
            expect(p1.ServerMajorVersion).toBe(16);
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).not.toHaveBeenCalled();

            const p2 = new PostgreSQLDataProvider();
            expect(await p2.ConfigWithSharedPool(cfg, p1.DatabaseConnection)).toBe(true);
            expect(p2.ServerVersionNum).toBe(160004);
            expect(p2.ServerMajorVersion).toBe(16);
            expect(poolQuery).toHaveBeenCalledTimes(1);
            expect(testHooks.logErrorSpy).not.toHaveBeenCalled();
        });
    });
});
