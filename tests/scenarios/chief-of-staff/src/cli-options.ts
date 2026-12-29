import os from 'node:os';
import path from 'node:path';

export interface ParsedCliOptions {
    ceoEmail: string;
    confirmDb: string | null;
    mockCommDir: string;
    markdownReportPath: string | null;
    jsonReportPath: string | null;
    keepData: boolean;
    maxResearchRunCostUSD: number;
    maxDailyResearchCostUSD: number;
    envPath: string | null;
}

/**
 * Parses CLI flags and environment defaults for the Chief of Staff multi-week scenario runner.
 * Defaults `keepData` to `false` (automatic teardown and config restore on exit) unless `--keep-data`
 * or `COS_SCENARIO_KEEP_DATA=true` is explicitly specified.
 */
export function ParseScenarioCliArgs(
    argv: readonly string[],
    env: Readonly<Record<string, string | undefined>> = process.env
): ParsedCliOptions {
    const opts: ParsedCliOptions = {
        ceoEmail: (env['COS_SCENARIO_CEO_EMAIL'] ?? '').trim(),
        confirmDb: (env['COS_SCENARIO_CONFIRM_DB'] ?? '').trim() || null,
        mockCommDir:
            env['COS_SCENARIO_MOCK_COMM_DIR'] ??
            path.join(os.tmpdir(), `mj-cos-ceo-scenario-comms-${Date.now()}`),
        markdownReportPath: env['COS_SCENARIO_REPORT_MD'] ?? null,
        jsonReportPath: env['COS_SCENARIO_REPORT_JSON'] ?? null,
        keepData: env['COS_SCENARIO_KEEP_DATA'] === 'true',
        maxResearchRunCostUSD: 0.5,
        maxDailyResearchCostUSD: 2.5,
        envPath: null,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = argv[i + 1];
        if (arg === '--ceo-email' && next) {
            opts.ceoEmail = next.trim();
            i++;
        } else if (arg === '--confirm-db' && next) {
            opts.confirmDb = next.trim();
            i++;
        } else if (arg === '--mock-comm-dir' && next) {
            opts.mockCommDir = next;
            i++;
        } else if (arg === '--report' && next) {
            opts.markdownReportPath = next;
            i++;
        } else if (arg === '--json-report' && next) {
            opts.jsonReportPath = next;
            i++;
        } else if (arg === '--env' && next) {
            opts.envPath = next;
            i++;
        } else if (arg === '--max-run-cost' && next) {
            const parsed = Number(next);
            if (Number.isFinite(parsed) && parsed > 0) {
                opts.maxResearchRunCostUSD = parsed;
            }
            i++;
        } else if (arg === '--max-daily-cost' && next) {
            const parsed = Number(next);
            if (Number.isFinite(parsed) && parsed > 0) {
                opts.maxDailyResearchCostUSD = parsed;
            }
            i++;
        } else if (arg === '--keep-data') {
            opts.keepData = true;
        } else if (arg === '--cleanup' || arg === '--no-keep-data') {
            opts.keepData = false;
        }
    }

    return opts;
}

/**
 * Prevents accidental execution against an unintended or production database by requiring
 * `--confirm-db <dbName>` (or `COS_SCENARIO_CONFIRM_DB=<dbName>`) to explicitly match `DB_DATABASE`.
 */
export function ValidateScenarioDatabaseGuard(
    targetDatabase: string | undefined,
    confirmDb: string | null
): string {
    const dbName = (targetDatabase ?? '').trim();
    if (!dbName) {
        throw new Error(
            'Missing required DB_DATABASE environment variable. Point this runner only at a disposable scenario database.'
        );
    }
    const confirmation = (confirmDb ?? '').trim();
    if (!confirmation) {
        throw new Error(
            `Refusing to run against database "${dbName}" without explicit confirmation. Pass --confirm-db ${dbName} (or set COS_SCENARIO_CONFIRM_DB=${dbName}) to confirm this is a disposable scenario database.`
        );
    }
    if (confirmation.toLowerCase() !== dbName.toLowerCase()) {
        throw new Error(
            `Database safety guard mismatch: --confirm-db "${confirmation}" does not match DB_DATABASE "${dbName}".`
        );
    }
    return dbName;
}
