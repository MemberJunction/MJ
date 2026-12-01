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

    describe('ISJSON and JSON_VALUE on PostgreSQL 16+ (pg_input_is_valid)', () => {
        const t16 = (sql: string) => provider.TranslateTSQLDateFunctions(sql, 16);

        it('translates ISJSON using pg_input_is_valid on PG 16+', () => {
            const out = t16(`ISJSON("Configuration") = 1`);
            expect(out).toBe(
                `(CASE WHEN ("Configuration") IS NULL THEN NULL WHEN pg_input_is_valid(("Configuration")::text, 'jsonb') AND left(btrim(("Configuration")::text), 1) IN ('{', '[') THEN 1 ELSE 0 END) = 1`,
            );
        });

        it('translates single-level and nested JSON_VALUE with pg_input_is_valid guard on PG 16+', () => {
            expect(t16(`JSON_VALUE("Configuration", '$.Enabled') = 'true'`)).toBe(
                `(CASE WHEN ("Configuration") IS NOT NULL AND pg_input_is_valid(("Configuration")::text, 'jsonb') THEN (("Configuration")::jsonb #>> ARRAY['Enabled']) ELSE NULL END) = 'true'`,
            );
            expect(t16(`JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') = 'true'`)).toBe(
                `(CASE WHEN ("Configuration") IS NOT NULL AND pg_input_is_valid(("Configuration")::text, 'jsonb') THEN (("Configuration")::jsonb #>> ARRAY['GraphOverlay', 'Enabled']) ELSE NULL END) = 'true'`,
            );
        });

        it('guards CASE WHEN ISJSON(...) = 1 THEN JSON_VALUE(...) ELSE NULL END with pg_input_is_valid so {oops never throws on PG 16+', () => {
            const out = t16(
                `CASE WHEN ISJSON("Configuration") = 1 THEN JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') ELSE NULL END = 'true'`,
            );
            expect(out).not.toMatch(/\b(ISJSON|JSON_VALUE)\b/i);
            expect(out).toContain(`pg_input_is_valid(("Configuration")::text, 'jsonb')`);
            expect(out).toContain(`#>> ARRAY['GraphOverlay', 'Enabled']`);
        });

        it('leaves complex unsupported JSON paths verbatim', () => {
            expect(t16(`JSON_VALUE("Configuration", '$.items[0].name') = 'x'`))
                .toBe(`JSON_VALUE("Configuration", '$.items[0].name') = 'x'`);
        });
    });

    describe('ISJSON and JSON_VALUE on PostgreSQL 14 & 15 (zero pg_input_is_valid, zero ::jsonb cast)', () => {
        const t14 = (sql: string) => provider.TranslateTSQLDateFunctions(sql, 14);
        const t15 = (sql: string) => provider.TranslateTSQLDateFunctions(sql, 15);

        it('defaults conservatively to PG 14/15-safe translation when server version is not confirmed >= 16', () => {
            const unprobed = new PostgreSQLDataProvider();
            expect(unprobed.ServerVersionNum).toBeNull();
            expect(unprobed.ServerMajorVersion).toBe(14);
            const out = unprobed.TranslateTSQLDateFunctions(
                `CASE WHEN ISJSON("Configuration") = 1 THEN JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') ELSE NULL END = 'true'`,
            );
            expect(out).not.toContain('pg_input_is_valid');
            expect(out).not.toContain('::jsonb');
            expect(out).toContain('regexp_match');
        });

        it('emits zero pg_input_is_valid and zero ::jsonb casts on both PG 14 and PG 15', () => {
            const clause = `CASE WHEN ISJSON("Configuration") = 1 THEN JSON_VALUE("Configuration", '$.GraphOverlay.Enabled') ELSE NULL END = 'true'`;
            for (const out of [t14(clause), t15(clause)]) {
                expect(out).not.toMatch(/\b(ISJSON|JSON_VALUE)\b/i);
                expect(out).not.toContain('pg_input_is_valid');
                expect(out).not.toContain('::jsonb');
                expect(out).toContain(`left(btrim(("Configuration")::text), 1) = '{' AND right(btrim(("Configuration")::text), 1) = '}'`);
                expect(out).toContain('regexp_match');
            }
        });

        it('extracts expected values and safely returns null on malformed strings ({oops, not-json, {bad}) using the emitted PG 14/15 regex', () => {
            const out = t14(`JSON_VALUE("Configuration", '$.GraphOverlay.Enabled')`);
            const match = out.match(/regexp_match\(\("Configuration"\)::text, '([^']+)'\)/);
            expect(match).not.toBeNull();
            const regex = new RegExp(match![1]);
            const evalVal = (raw: string): string | null => {
                const trimmed = raw.trim();
                if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
                const m = regex.exec(raw);
                return m ? (m[1] ?? m[2] ?? null) : null;
            };

            expect(evalVal('{oops')).toBeNull();
            expect(evalVal('not-json')).toBeNull();
            expect(evalVal('{bad: json}')).toBeNull();
            expect(evalVal('{"GraphOverlay":{"Enabled":true')).toBeNull();
            expect(evalVal('{"OtherFeature":{"Enabled":true}}')).toBeNull();
            expect(evalVal('{"GraphOverlay":{"Note":"\\"Enabled\\":true"}}')).toBeNull();
            expect(evalVal('{"GraphOverlay":{"Enabled":false,"EnableGraphOverlay":true}}')).toBe('false');
            expect(evalVal('{"GraphOverlay":{"Enabled":true}}')).toBe('true');
            expect(evalVal('{"GraphOverlay":{"TargetGraphs":[{"GraphID":"aaa"}],"Enabled":true}}')).toBe('true');
            expect(evalVal('{"Other":{"Enabled":false},"GraphOverlay":{"SynthesizerKey":"k","Enabled":true}}')).toBe('true');
        });

        it('extracts string values like ExtractionPromptName and ignores JSON null via the PG 14/15 regex', () => {
            const out = t14(`JSON_VALUE(cs."Configuration", '$.GraphOverlay.ExtractionPromptName')`);
            const match = out.match(/regexp_match\(\(cs\."Configuration"\)::text, '([^']+)'\)/);
            expect(match).not.toBeNull();
            const regex = new RegExp(match![1]);
            const evalVal = (raw: string): string | null => {
                const m = regex.exec(raw);
                return m ? (m[1] ?? m[2] ?? null) : null;
            };

            expect(evalVal('{"GraphOverlay":{"Enabled":true,"ExtractionPromptName":"W1B14 Isolated Prompt abc"}}')).toBe(
                'W1B14 Isolated Prompt abc',
            );
            expect(evalVal('{"GraphOverlay":{"Enabled":true,"ExtractionPromptName":null}}')).toBeNull();
            expect(evalVal('{oops')).toBeNull();
        });

        it('ignores ISJSON inside single-quoted string literals', () => {
            expect(t14(`Note = 'ISJSON(x) = 1' AND ISJSON("Cfg") = 1`))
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

        it('translates the full ScopeFilter cleanly on PG 16+ using pg_input_is_valid and zero TRY_CAST', () => {
            const bracketQuoted = rawFilter.replace(/\[(\w[\w\s]*)\]/g, '"$1"');
            const translated = provider.TranslateTSQLDateFunctions(bracketQuoted, 16);
            expect(translated).not.toMatch(/\b(ISJSON|JSON_VALUE|TRY_CAST|CONVERT|GETUTCDATE)\b/i);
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
            expect(autoQuoted).toContain(`ARRAY['GraphOverlay', 'Enabled']`);
        });

        it('translates the full ScopeFilter cleanly on PG 14 & 15 with zero pg_input_is_valid, zero ::jsonb, and zero TRY_CAST', () => {
            const bracketQuoted = rawFilter.replace(/\[(\w[\w\s]*)\]/g, '"$1"');
            const translated = provider.TranslateTSQLDateFunctions(bracketQuoted, 14);
            expect(translated).not.toMatch(/\b(ISJSON|JSON_VALUE|TRY_CAST|CONVERT|GETUTCDATE)\b/i);
            expect(translated).not.toContain('pg_input_is_valid');
            expect(translated).not.toContain('::jsonb');
            expect(translated).toContain('regexp_match');
            expect(translated).toContain(`to_char(((NOW() AT TIME ZONE 'UTC')), 'YYYY-MM-DD"T"HH24:MI:SS')`);

            const autoQuoted = provider.AutoQuoteIdentifiers(`SELECT "ID" FROM __mj."vwContentItems" WHERE ${translated}`);
            expect(autoQuoted).not.toContain('"regexp_match"');
            expect(autoQuoted).not.toContain('"COALESCE"');
            expect(autoQuoted).not.toContain('"to_char"');
            expect(autoQuoted).not.toContain('"pg_input_is_valid"');
        });
    });
});
