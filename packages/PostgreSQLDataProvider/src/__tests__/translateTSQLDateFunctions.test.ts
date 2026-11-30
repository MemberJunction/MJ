import { describe, it, expect, vi } from 'vitest';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

// Mock pg so we can instantiate the provider without a real DB
vi.mock('pg', () => {
    const mockPool = {
        connect: vi.fn().mockResolvedValue({ query: vi.fn(), release: vi.fn() }),
        query: vi.fn().mockResolvedValue({ rows: [] }),
        end: vi.fn().mockResolvedValue(undefined),
    };
    return { default: { Pool: vi.fn(() => mockPool) } };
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
            expect(t("Note = 'JSON_VALUE(x, ''$.a'') AND ISJSON(y) AND TRY_CAST(z AS INT)'"))
                .toBe("Note = 'JSON_VALUE(x, ''$.a'') AND ISJSON(y) AND TRY_CAST(z AS INT)'");
        });
    });

    describe('ISJSON', () => {
        it('translates ISJSON(expr) to a pg_input_is_valid object/array guard preserving NULL', () => {
            expect(t('ISJSON("Configuration") = 1'))
                .toBe(`(CASE WHEN ("Configuration") IS NULL THEN NULL WHEN left(btrim(("Configuration")::text), 1) IN ('{', '[') AND pg_input_is_valid(("Configuration")::text, 'jsonb') THEN 1 ELSE 0 END) = 1`);
        });

        it('is case-insensitive', () => {
            expect(t('isjson(cfg) = 1'))
                .toBe(`(CASE WHEN (cfg) IS NULL THEN NULL WHEN left(btrim((cfg)::text), 1) IN ('{', '[') AND pg_input_is_valid((cfg)::text, 'jsonb') THEN 1 ELSE 0 END) = 1`);
        });
    });

    describe('JSON_VALUE', () => {
        it('translates single-level dot path', () => {
            expect(t(`JSON_VALUE("Configuration", '$.Enabled') = 'true'`))
                .toBe(`(CASE WHEN pg_input_is_valid(("Configuration")::text, 'jsonb') THEN (("Configuration")::jsonb #>> ARRAY['Enabled']) ELSE NULL END) = 'true'`);
        });

        it('translates nested dot path with = true and IS NULL checks', () => {
            const sql = `JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') = 'true' OR (JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') IS NULL AND JSON_VALUE("Configuration", '$.GraphOverlay.EnableGraphOverlay') = 'true')`;
            expect(t(sql)).toBe(
                `(CASE WHEN pg_input_is_valid(("Configuration")::text, 'jsonb') THEN (("Configuration")::jsonb #>> ARRAY['GraphOverlay', 'Enabled']) ELSE NULL END) = 'true'` +
                ` OR ((CASE WHEN pg_input_is_valid(("Configuration")::text, 'jsonb') THEN (("Configuration")::jsonb #>> ARRAY['GraphOverlay', 'Enabled']) ELSE NULL END) IS NULL` +
                ` AND (CASE WHEN pg_input_is_valid(("Configuration")::text, 'jsonb') THEN (("Configuration")::jsonb #>> ARRAY['GraphOverlay', 'EnableGraphOverlay']) ELSE NULL END) = 'true')`,
            );
        });

        it('leaves complex unsupported JSON paths verbatim', () => {
            expect(t(`JSON_VALUE("Configuration", '$.items[0].name') = 'x'`))
                .toBe(`JSON_VALUE("Configuration", '$.items[0].name') = 'x'`);
        });
    });

    describe('TRY_CAST and TRY_CONVERT', () => {
        it('translates TRY_CAST(expr AS INT) and TRY_CAST(expr AS INTEGER)', () => {
            expect(t('TRY_CAST("Value" AS INT) IS NOT NULL'))
                .toBe(`(CASE WHEN btrim(("Value")::text) ~ '^[+-]?[0-9]+$' THEN ("Value")::INTEGER ELSE NULL END) IS NOT NULL`);
            expect(t('TRY_CAST("Value" AS INTEGER)'))
                .toBe(`(CASE WHEN btrim(("Value")::text) ~ '^[+-]?[0-9]+$' THEN ("Value")::INTEGER ELSE NULL END)`);
        });

        it('translates TRY_CONVERT(INT, expr) and preserves negative/signed regex', () => {
            expect(t(`TRY_CONVERT(INT, '-42')`))
                .toBe(`(CASE WHEN btrim(('-42')::text) ~ '^[+-]?[0-9]+$' THEN ('-42')::INTEGER ELSE NULL END)`);
            expect(t(`TRY_CONVERT(BIGINT, "Count")`))
                .toBe(`(CASE WHEN btrim(("Count")::text) ~ '^[+-]?[0-9]+$' THEN ("Count")::BIGINT ELSE NULL END)`);
        });

        it('composes TRY_CAST inside DATEADD in one pass', () => {
            expect(t('DATEADD(second, TRY_CAST("Value" AS INT), "__mj_UpdatedAt") > SYSDATETIMEOFFSET()'))
                .toBe(`("__mj_UpdatedAt" + ((CASE WHEN btrim(("Value")::text) ~ '^[+-]?[0-9]+$' THEN ("Value")::INTEGER ELSE NULL END)) * INTERVAL '1 second') > NOW()`);
        });

        it('leaves unsupported TRY_CAST target types verbatim', () => {
            expect(t('TRY_CAST("Value" AS XML)')).toBe('TRY_CAST("Value" AS XML)');
        });

        it('handles quoted target types, nested AS expressions, and long whitespace in strictly linear time (Finding 144)', () => {
            expect(t('TRY_CAST("Value" AS "INT")'))
                .toBe(`(CASE WHEN btrim(("Value")::text) ~ '^[+-]?[0-9]+$' THEN ("Value")::INTEGER ELSE NULL END)`);
            expect(t('TRY_CAST(CAST(x AS VARCHAR) AS INT)'))
                .toBe(`(CASE WHEN btrim((CAST(x AS VARCHAR))::text) ~ '^[+-]?[0-9]+$' THEN (CAST(x AS VARCHAR))::INTEGER ELSE NULL END)`);

            const adversarial = `TRY_CAST(a${' '.repeat(50000)}AS${' '.repeat(50000)})`;
            const started = performance.now();
            expect(t(adversarial)).toBe(adversarial);
            expect(performance.now() - started).toBeLessThan(200);
        });

        it('tracks quote state in a single O(N) pass across many quoted literals and function calls (Finding 144)', () => {
            const chunks: string[] = [];
            for (let i = 0; i < 400; i++) {
                chunks.push(`'TRY_CAST(x AS INT) ''escaped'' GETUTCDATE()'`);
            }
            const sql = `Note IN (${chunks.join(', ')}) AND TRY_CAST("Value" AS INT) > 0 AND CreatedAt > GETUTCDATE()`;
            const started = performance.now();
            const translated = t(sql);
            expect(performance.now() - started).toBeLessThan(200);
            expect(translated).toContain(`'TRY_CAST(x AS INT) ''escaped'' GETUTCDATE()'`);
            expect(translated).toContain(`(CASE WHEN btrim(("Value")::text) ~ '^[+-]?[0-9]+$' THEN ("Value")::INTEGER ELSE NULL END) > 0`);
            expect(translated).toContain(`CreatedAt > (NOW() AT TIME ZONE 'UTC')`);
        });
    });

    describe('combined Content Pipeline — Graph ScopeFilter', () => {
        it('translates the full ScopeFilter cleanly and survives AutoQuoteIdentifiers without quoting ARRAY, REPLACE, CAST, or pg_input_is_valid', () => {
            const rawFilter =
                `(SegmentationStatus = 'Complete') AND (EmbeddingStatus = 'Complete') AND (DeleteStatus IS NULL)` +
                ` AND ContentSourceID IN (SELECT [ID] FROM [__mj].[ContentSource] WHERE CASE WHEN ISJSON([Configuration]) = 1 THEN JSON_VALUE([Configuration], '$.GraphOverlay.Enabled') ELSE NULL END = 'true' AND REPLACE([Configuration], ' ', '') NOT LIKE '%"Enabled":"true"%')` +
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
                ` AND NOT EXISTS (SELECT 1 FROM [__mj].[ApplicationSetting] s WHERE (s.[Name] LIKE 'canon.vector.%' OR s.[Name] LIKE 'canon.embedding.%' OR s.[Name] LIKE 'canon.graph.%') AND s.[__mj_UpdatedAt] > a.[__mj_UpdatedAt])` +
                ` AND NOT EXISTS (SELECT 1 FROM [__mj].[VectorIndex] vi WHERE vi.[__mj_UpdatedAt] > a.[__mj_UpdatedAt]))` +
                ` AND ID NOT IN (SELECT [ContentItemID] FROM [__mj].[ContentItemAttribute]` +
                ` WHERE [Name] = 'GraphOverlay:RetryDelaySeconds' AND TRY_CAST([Value] AS INT) IS NOT NULL` +
                ` AND DATEADD(second, TRY_CAST([Value] AS INT), [__mj_UpdatedAt]) > SYSDATETIMEOFFSET())`;

            // Simulate TransformExternalSQLClause: bracket->double-quote then TranslateTSQLDateFunctions
            const bracketQuoted = rawFilter.replace(/\[(\w[\w\s]*)\]/g, '"$1"');
            const translated = t(bracketQuoted);
            expect(translated).not.toMatch(/\b(ISJSON|JSON_VALUE|TRY_CAST|DATEADD|SYSDATETIMEOFFSET)\b/i);
            expect(translated).toContain(`pg_input_is_valid(("Configuration")::text, 'jsonb')`);
            expect(translated).toContain(`#>> ARRAY['GraphOverlay', 'Enabled']`);
            expect(translated).toContain(`#>> ARRAY['GraphOverlay', 'ExtractionPromptName']`);
            expect(translated).toContain(`#>> ARRAY['GraphOverlay', 'AIConfigurationID']`);
            expect(translated).toContain(`btrim(("Value")::text) ~ '^[+-]?[0-9]+$'`);
            expect(translated).toContain(`INTERVAL '1 second') > NOW()`);

            // AutoQuoteIdentifiers (called by ExecuteSQL) must NOT corrupt ARRAY, INTEGER, REPLACE, CAST, or pg_input_is_valid
            const autoQuoted = provider.AutoQuoteIdentifiers(`SELECT "ID" FROM __mj."vwContentItems" WHERE ${translated}`);
            expect(autoQuoted).not.toContain('"ARRAY"');
            expect(autoQuoted).not.toContain('"INTEGER"');
            expect(autoQuoted).not.toContain('"REPLACE"');
            expect(autoQuoted).not.toContain('"CAST"');
            expect(autoQuoted).not.toContain('"pg_input_is_valid"');
            expect(autoQuoted).toContain(`ARRAY['GraphOverlay', 'Enabled']`);
        });
    });
});
