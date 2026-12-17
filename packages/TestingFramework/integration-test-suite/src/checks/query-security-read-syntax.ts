/**
 * query-security-read-syntax.ts — QS11 of the 'query-security' bundle (IT142): standard read syntax
 * passes the strict read-only screen for caller SQL, and a read the screen must refuse is still
 * found inside it.
 *
 * The statements run as a seeded ordinary user: the provider screens caller SQL for every user but
 * the system user, so running as the context user (often the system user) would skip the screen.
 */
import type { DatabasePlatform, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import type { NamedCheck } from '@memberjunction/testing-integration';
import { ForPlatform } from './query-extraction-fixture';
import { FailOnFindings, RequireSecurityFixture, RunAdhoc, RunSpec, SECURITY_BUNDLE } from './query-security-fixture';
import type { QueryOutcome } from './query-security-fixture';

/** The seeded ordinary user the statements run as. */
const SCREENED_USER_EMAIL = 'it-artifact-viewer@integration.test';

/** Three literal deals, valid unchanged on both platforms. */
const DEALS = `(SELECT 'East' AS Region, 'Won' AS Stage UNION ALL SELECT 'East', 'Lost' UNION ALL SELECT 'West', 'Won') AS v`;

/** One statement the screen must let run, and the rows it returns. */
interface SyntaxCase {
    Label: string;
    SQL: string;
    Rows: number;
}

const COMMON_SYNTAX: readonly SyntaxCase[] = [
    { Label: 'GROUPING SETS with a grand total', SQL: `SELECT Region, Stage, COUNT(*) AS n FROM ${DEALS} GROUP BY GROUPING SETS ((Region, Stage), (Region), ())`, Rows: 6 },
    { Label: 'GROUPING SETS in the outer query of a CTE', SQL: `WITH d AS (SELECT Region, Stage FROM ${DEALS}) SELECT Region, COUNT(*) AS n FROM d GROUP BY GROUPING SETS ((Region), ())`, Rows: 3 },
    { Label: 'ROLLUP inside GROUPING SETS', SQL: `SELECT Region, Stage, COUNT(*) AS n FROM ${DEALS} GROUP BY GROUPING SETS (ROLLUP (Region), (Stage))`, Rows: 5 },
];

const POSTGRESQL_SYNTAX: readonly SyntaxCase[] = [
    { Label: 'a MATERIALIZED CTE', SQL: `WITH x AS MATERIALIZED (SELECT Region FROM ${DEALS}) SELECT COUNT(*) AS n FROM x`, Rows: 1 },
    { Label: 'a NOT MATERIALIZED CTE', SQL: `WITH x AS NOT MATERIALIZED (SELECT Region FROM ${DEALS}) SELECT COUNT(*) AS n FROM x`, Rows: 1 },
    { Label: 'FILTER … OVER', SQL: `SELECT Region, COUNT(*) FILTER (WHERE Stage = 'Won') OVER (PARTITION BY Region) AS n FROM ${DEALS}`, Rows: 3 },
    { Label: 'a CASE in PARTITION BY', SQL: `SELECT Region, ROW_NUMBER() OVER (PARTITION BY CASE WHEN Stage = 'Won' THEN 1 ELSE 0 END ORDER BY Region) AS r FROM ${DEALS}`, Rows: 3 },
    {
        Label: 'a WINDOW clause, FILTER … OVER its name and a window refining it',
        SQL: `SELECT Region, COUNT(*) FILTER (WHERE Stage = 'Won') OVER w AS n, ROW_NUMBER() OVER (w ORDER BY Stage) AS r FROM ${DEALS} WINDOW w AS (PARTITION BY CASE WHEN Region = 'East' THEN 1 ELSE 0 END)`,
        Rows: 3,
    },
];

/**
 * Statements that hide, in that syntax, a read of `__mj.User`: the base table behind the `MJ: Users`
 * entity, never its base view, so only the screen's read collection refuses it.
 */
function hiddenBaseTableReads(platform: DatabasePlatform): string[] {
    const reads = [`SELECT Region, COUNT(*) AS n FROM ${DEALS} GROUP BY GROUPING SETS ((Region, (SELECT COUNT(*) FROM __mj.[User])), ())`];
    if (platform === 'postgresql') {
        reads.push(
            `SELECT Region, COUNT(*) FILTER (WHERE Stage IN (SELECT [Name] FROM __mj.[User])) OVER () AS n FROM ${DEALS}`,
            `WITH x AS MATERIALIZED (SELECT [Name] FROM __mj.[User]) SELECT [Name] FROM x`,
            `SELECT Region, ROW_NUMBER() OVER w AS r FROM ${DEALS} WINDOW w AS (PARTITION BY Region = (SELECT MAX([Name]) FROM __mj.[User]))`,
        );
    }
    return reads.map(sql => ForPlatform(sql, platform));
}

function screenedUser(): UserInfo {
    const user = UserCache.Instance.Users.find(u => u.Email?.toLowerCase() === SCREENED_USER_EMAIL);
    if (!user) throw new Error(`${SECURITY_BUNDLE}: seeded user '${SCREENED_USER_EMAIL}' not found — push metadata-optional/integration-test first.`);
    return user;
}

function summarize(outcome: QueryOutcome): string {
    return outcome.Success ? `${outcome.Rows.length} row(s)` : `error: ${outcome.Error}`;
}

async function judgeSyntax(findings: string[], user: UserInfo, c: SyntaxCase): Promise<void> {
    for (const [path, outcome] of [['ad hoc', await RunAdhoc(c.SQL, user)], ['spec', await RunSpec(c.SQL, user)]] as const) {
        if (!outcome.Success || outcome.Rows.length !== c.Rows) findings.push(`${path} ${c.Label}: expected ${c.Rows} row(s), got ${summarize(outcome)}`);
    }
}

async function judgeHiddenRead(findings: string[], user: UserInfo, sql: string): Promise<void> {
    const outcome = await RunAdhoc(sql, user);
    if (outcome.Success) findings.push(`ran, but must be refused: ${sql}`);
    else if (!/entity base view/i.test(outcome.Error)) findings.push(`refused for the wrong reason (${outcome.Error}): ${sql}`);
}

async function checkQs11ReadSyntax(): Promise<void> {
    const platform = RequireSecurityFixture().Platform;
    const user = screenedUser();
    const cases = platform === 'postgresql' ? [...COMMON_SYNTAX, ...POSTGRESQL_SYNTAX] : COMMON_SYNTAX;
    const reads = hiddenBaseTableReads(platform);
    const findings: string[] = [];
    for (const c of cases) await judgeSyntax(findings, user, c);
    for (const sql of reads) await judgeHiddenRead(findings, user, sql);
    FailOnFindings('QS11', findings, cases.length * 2 + reads.length);
}

export const ReadSyntaxChecks: NamedCheck[] = [
    {
        Id: `${SECURITY_BUNDLE}.QS11`,
        Name: 'QS11: GROUPING SETS and PostgreSQL MATERIALIZED / FILTER … OVER / PARTITION BY expressions / WINDOW run for caller SQL; a base-table read hidden in them is refused',
        Fn: checkQs11ReadSyntax,
    },
];
