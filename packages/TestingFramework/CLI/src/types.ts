/**
 * @fileoverview CLI-specific types and interfaces
 * @module @memberjunction/testing-cli
 */

/**
 * Output format options for CLI commands
 */
export type OutputFormat = 'console' | 'json' | 'markdown';

/**
 * CLI configuration loaded from mj.config.cjs
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CLIConfig {
    defaultEnvironment?: string;
    defaultFormat?: OutputFormat;
    failFast?: boolean;
    parallel?: boolean;
    maxParallelTests?: number;
    timeout?: number;
    database?: {
        host?: string;
        name?: string;
        port?: number;
        username?: string;
        password?: string;
        schema?: string;
    };
}

/**
 * Common flags shared across commands
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CommonFlags {
    format?: OutputFormat;
    output?: string;
    verbose?: boolean;
    /**
     * Path to a CommonJS or ESM module that exports custom `IOracle` classes
     * or instances. Each exported oracle is registered on the engine before
     * the test/suite runs — used by non-MJ adopters (Mode C) to plug their
     * own oracle types without modifying TestingFramework.
     */
    oraclesModule?: string;
    /** Ad-hoc integration-check module to preload (config `testing.checkModules` is the durable form). */
    checksModule?: string;
}

/**
 * Flags for run command
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RunFlags extends CommonFlags {
    name?: string;
    suite?: string;
    tag?: string;
    category?: string;
    difficulty?: string;
    all?: boolean;
    dryRun?: boolean;
    environment?: string;
    /**
     * Variable values to pass to the test (format: name=value)
     * Can be specified multiple times for multiple variables
     */
    var?: string[];
    /** `name|id` or `name|id@version`. Overrides the rubric for this run. */
    rubric?: string;
}

/**
 * Flags for suite command
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SuiteFlags extends CommonFlags {
    name?: string;
    parallel?: boolean;
    failFast?: boolean;
    sequence?: string;
    /**
     * Variable values to pass to all tests in the suite (format: name=value)
     * Can be specified multiple times for multiple variables
     */
    var?: string[];
    /**
     * Maximum number of parallel workers (default 4).
     */
    maxParallel?: number;
    /**
     * Delay in milliseconds between test executions.
     * Useful for avoiding rate limits (e.g., Auth0 brute-force protection).
     */
    delay?: number;
    /**
     * Run each test N times to detect flakiness via score variance.
     * Tests with score variance > 0.3 across iterations are flagged [FLAKY].
     * Recommended: 3 (statistical minimum), 5 (more reliable detection).
     */
    flakyCheck?: number;
    /** `name|id` or `name|id@version`. Overrides the rubric for every test in the suite. */
    rubric?: string;
    /**
     * Partition suite execution across multiple worker processes (`<index>/<total>`, 1-based,
     * e.g. `1/3`, `2/3`, `3/3`) using duration-aware LPT load balancing while preserving
     * suite sequence order within each shard.
     */
    shard?: string;
    /**
     * Filter tests in the suite by transport layer (`'server'` | `'client'` | `'all'`).
     */
    transport?: 'server' | 'client' | 'all';
    /** Run only these suite tests, by exact name. */
    test?: string[];
    /** Exclude these suite tests from execution, by exact name. */
    excludeTest?: string[];
}

/**
 * Flags for list command
 */
/** Flags for `mj test scripts` — replay-script review and promotion. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ScriptsFlags extends CommonFlags {
    /** Narrow to one test by name or ID. */
    test?: string;
    /** Promote the pending script(s) into the slot replay uses. */
    promote?: boolean;
    /** Drop the pending script(s), leaving the promoted one in place. */
    discard?: boolean;
    /** Confirm a bulk --promote/--discard that was not narrowed to one test. */
    yes?: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ListFlags extends CommonFlags {
    type?: string;
    suites?: boolean;
    types?: boolean;
    tag?: string;
    status?: string;
    /**
     * Show available variables for the test/test type
     */
    showVariables?: boolean;
}

/**
 * Flags for validate command
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ValidateFlags extends CommonFlags {
    all?: boolean;
    type?: string;
    saveReport?: boolean;
}

/**
 * Flags for report command
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ReportFlags extends CommonFlags {
    suite?: string;
    test?: string;
    from?: string;
    to?: string;
    includeCosts?: boolean;
    includeTrends?: boolean;
}

/**
 * Flags for history command
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface HistoryFlags extends CommonFlags {
    recent?: number;
    from?: string;
    status?: string;
}

/**
 * Flags for compare command
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CompareFlags extends CommonFlags {
    version?: string[];
    commit?: string[];
    diffOnly?: boolean;
    /** Compare the two most recent completed suite runs */
    latest?: boolean;
    /** Compare two results.json files directly (no DB needed). Takes two file paths. */
    fromJson?: string[];
    /**
     * Filter suite runs by a single tag. Matches against `MJTestSuiteRunEntity.Tags`,
     * which is a JSON array string (e.g., `["staging-nightly","sonnet-4.6"]`).
     * Used to isolate runs from a specific source environment when an archive MJ
     * holds multiple sources side-by-side. DB mode only — `--from-json` ignores it
     * because `results.json` does not currently emit the Tags field.
     */
    tag?: string;
}

/**
 * Flags for `mj test benchmark` — executes tests/suites through TestEngine with automatic
 * machine capability fingerprinting and multi-profile baseline comparison.
 */
export interface BenchmarkFlags extends CommonFlags {
    /** Test suite ID or name to benchmark. */
    Suite?: string;
    /** Single test ID or name to benchmark. */
    Test?: string;
    /** Compare run metrics against the matching `MachineProfileKey` baseline (default: true). */
    Compare?: boolean;
    /** Update `baselines.json` for the current `MachineProfileKey` after execution. */
    UpdateBaseline?: boolean;
    /** Path to multi-profile `baselines.json` (default: `./benchmark-logs/baselines.json`). */
    BaselineFile?: string;
    /** Path to append-only `history.jsonl` (default: `./benchmark-logs/history.jsonl`). */
    HistoryFile?: string;
    /** Optional directory to write `latest.json` and `latest.md` artifacts. */
    ArtifactsDir?: string;
    /** Promote WARN calibrated latency regressions to FAIL. */
    StrictTiming?: boolean;
    /** Optional git commit SHA override recorded in baseline/history entries. */
    Commit?: string;
    /** Explicit database engine override (`sqlserver` or `postgresql`). */
    DbEngine?: 'sqlserver' | 'postgresql';
    /** Explicit database host topology override. */
    DbHostType?: 'local-docker' | 'ci-container' | 'local-native' | 'remote';
    /** Skip the `SELECT 1` DB roundtrip calibration probe. */
    SkipDbCalibration?: boolean;
    /** Environment context (dev, staging, prod). */
    Environment?: string;
    /** Variable values to pass to the test/suite (format: name=value). */
    Var?: string[];
    /** Filter suite tests by transport layer (`server`, `client`, or `all`). */
    Transport?: 'server' | 'client' | 'all';
    /** Run only these suite tests, by exact name. */
    FilterTests?: string[];
    /** Exclude these suite tests from execution, by exact name. */
    ExcludeTests?: string[];
}
