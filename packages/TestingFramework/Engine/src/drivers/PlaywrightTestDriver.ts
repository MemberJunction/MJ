/**
 * @fileoverview Test driver that bridges existing Playwright `*.spec.ts` / `*.spec.mjs`
 * suites into MJ: Tests / MJ: Test Runs / MJ: Test Suite Runs via safe subprocess execution
 * (zero shell interpolation) and structured JSON reporter parsing.
 * @module @memberjunction/testing-engine
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve as resolvePath } from 'node:path';
import { RegisterClass } from '@memberjunction/global';
import type { MJTestEntity } from '@memberjunction/core-entities';
import { BaseTestDriver, DEFAULT_TEST_TIMEOUT_MS } from './BaseTestDriver';
import type {
    DriverExecutionContext,
    DriverExecutionResult,
    OracleResult,
    TestRunOutputItem,
    ValidationError,
    ValidationResult,
} from '../types';
import { ResolveWorldVariables } from '../world-manifest/schema';
import { LoadWorldManifestFile } from '../world-manifest/io';
import type { WorldManifest } from '../world-manifest/types';

/** Default Playwright reporter required for structured result extraction. */
const DEFAULT_PLAYWRIGHT_REPORTER = 'json';

/** Canonical target type stamped on every PlaywrightTestDriver result. */
export const PLAYWRIGHT_TARGET_TYPE = 'Playwright';

/** Typed configuration accepted by {@link PlaywrightTestDriver}. */
export interface PlaywrightTestConfiguration {
    /** Relative or absolute path to the Playwright spec file or directory. */
    SpecPath: string;
    /** Optional Playwright config file path (`--config`; supports `{{world.*}}`). */
    ConfigPath?: string;
    /** Optional working directory for Playwright execution (supports `{{world.*}}`). */
    Cwd?: string;
    /** Optional Playwright project name (`--project`). */
    Project?: string;
    /** Optional base URL (supports `{{world.*}}` placeholders when a manifest is supplied). */
    BaseUrl?: string;
    /** Optional path to a `world-manifest.json` file for `{{world.*}}` variable substitution. */
    WorldManifestPath?: string;
    /** Optional environment variables passed to Playwright (values support `{{world.*}}`). */
    Env?: Record<string, string>;
    /** Optional execution timeout override in milliseconds. */
    TimeoutMs?: number;
    /** Optional Playwright `--grep` filter (supports `{{world.*}}` placeholders). */
    Grep?: string;
    /** Optional Playwright reporter override (defaults to `'json'`). */
    Reporter?: string;
    /** When false, any non-allowlisted skipped test fails the run. Defaults to false in strict/certification/LTS mode. */
    AllowSkipped?: boolean;
    /** Exact full spec titles (`suite > ... > spec`) allowed to be skipped. */
    AllowedSkippedTitles?: readonly string[];
    /** When true, enforces strict mode (disallows unallowlisted skips and defaults MaxFlakyTests to 0). */
    RequireAllExecuted?: boolean;
    /** When true, enables certification mode (disallows unallowlisted skips and defaults MaxFlakyTests to 0). */
    CertificationMode?: boolean;
    /** Optional release tier; `'lts'` activates strict certification mode. */
    Tier?: string;
    /** Maximum allowed flaky tests (passed on retry) before failing the run. Defaults to 0 (fail closed). */
    MaxFlakyTests?: number;
}

/** Raw JSON wire shape accepted in `MJTestEntity.Configuration` (camelCase or PascalCase). */
interface RawPlaywrightTestConfig {
    specPath?: string;
    SpecPath?: string;
    configPath?: string;
    ConfigPath?: string;
    cwd?: string;
    Cwd?: string;
    project?: string;
    Project?: string;
    baseUrl?: string;
    BaseUrl?: string;
    worldManifestPath?: string;
    WorldManifestPath?: string;
    env?: Record<string, string>;
    Env?: Record<string, string>;
    timeoutMs?: number;
    TimeoutMs?: number;
    grep?: string;
    Grep?: string;
    reporter?: string;
    Reporter?: string;
    allowSkipped?: boolean;
    AllowSkipped?: boolean;
    allowedSkippedTitles?: readonly string[];
    AllowedSkippedTitles?: readonly string[];
    requireAllExecuted?: boolean;
    RequireAllExecuted?: boolean;
    certificationMode?: boolean;
    CertificationMode?: boolean;
    tier?: string;
    Tier?: string;
    maxFlakyTests?: number;
    MaxFlakyTests?: number;
    maxExecutionTime?: number;
}

/** Signal listener and re-raise hooks used by {@link RunPlaywrightSubprocess} (injectable in unit tests). */
export interface PlaywrightSignalHooks {
    On: (signal: NodeJS.Signals, listener: () => void) => void;
    Off: (signal: NodeJS.Signals, listener: () => void) => void;
    Reraise: (signal: NodeJS.Signals) => void;
}

/** Outcome of running a subprocess without shell interpolation. */
export interface PlaywrightProcessResult {
    ExitCode: number | null;
    Stdout: string;
    Stderr: string;
    TimedOut?: boolean;
    ErrorCode?: string;
    ErrorMessage?: string;
}

/** Injectable subprocess runner used by {@link PlaywrightTestDriver} (mocked in unit tests). */
export type PlaywrightSubprocessRunner = (
    command: string,
    args: readonly string[],
    options: {
        Env: NodeJS.ProcessEnv;
        TimeoutMs: number;
        Cwd?: string;
    },
) => Promise<PlaywrightProcessResult>;

/** Injectable filesystem existence check for spec/manifest paths. */
export type PlaywrightPathChecker = (filePath: string) => boolean;

/** Injectable WorldManifest loader. */
export type PlaywrightManifestLoader = (filePath: string) => Promise<WorldManifest>;

/** Parsed summary of a Playwright JSON report. */
export interface ParsedPlaywrightReport {
    /** Count of cleanly passed tests (excludes skipped and flaky retries). */
    Passed: number;
    Failed: number;
    Skipped: number;
    Flaky: number;
    /** Explicit alias for flaky retry count (matches {@link Flaky}). */
    FlakyCount: number;
    /** Full spec titles (`suite > ... > spec`) that were skipped. */
    SkippedTitles: string[];
    /** Full spec titles (`suite > ... > spec`) that were flaky (passed on retry). */
    FlakyTitles: string[];
    DurationMs: number;
    OracleResults: OracleResult[];
    Outputs: TestRunOutputItem[];
}

interface PlaywrightJsonAttachment {
    name?: string;
    contentType?: string;
    path?: string;
}

interface PlaywrightJsonResult {
    status?: string;
    duration?: number;
    error?: { message?: string; stack?: string };
    errors?: Array<{ message?: string; stack?: string }>;
    attachments?: PlaywrightJsonAttachment[];
}

interface PlaywrightJsonTest {
    projectName?: string;
    expectedStatus?: string;
    status?: string;
    results?: PlaywrightJsonResult[];
}

interface PlaywrightJsonSpec {
    title?: string;
    file?: string;
    ok?: boolean;
    tests?: PlaywrightJsonTest[];
}

interface PlaywrightJsonSuite {
    title?: string;
    file?: string;
    specs?: PlaywrightJsonSpec[];
    suites?: PlaywrightJsonSuite[];
}

interface PlaywrightJsonReport {
    stats?: {
        expected?: number;
        unexpected?: number;
        skipped?: number;
        flaky?: number;
        duration?: number;
    };
    suites?: PlaywrightJsonSuite[];
}

const PLAYWRIGHT_MAX_BUFFER_BYTES = 20 * 1024 * 1024; // 20 MiB buffer for large Playwright JSON reports
const PLAYWRIGHT_KILL_GRACE_MS = 5_000; // 5s grace period between SIGTERM and SIGKILL on timeout
const DEFAULT_MAX_FLAKY_TESTS = 0; // Fail closed on flaky retries unless MaxFlakyTests is explicitly configured
const SIGNAL_EXIT_CODES: Partial<Record<NodeJS.Signals, number>> = {
    SIGINT: 130, // POSIX 128 + SIGINT(2)
    SIGTERM: 143, // POSIX 128 + SIGTERM(15)
};

function createDefaultSignalHooks(): PlaywrightSignalHooks {
    return {
        On: (signal, listener) => {
            process.on(signal, listener);
        },
        Off: (signal, listener) => {
            process.off(signal, listener);
        },
        Reraise: (signal) => {
            try {
                process.kill(process.pid, signal);
            } catch {
                // Process is already exiting.
            }
        },
    };
}

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
    if (pid === undefined) {
        return;
    }
    if (process.platform !== 'win32') {
        try {
            process.kill(-pid, signal);
            return;
        } catch {
            // Fallback to direct pid if process group is unavailable.
        }
    }
    try {
        process.kill(pid, signal);
    } catch {
        // Process already exited.
    }
}

/** Spawns a Playwright subprocess detached and kills its process group on timeout, parent signal, or stdio overflow. */
export function RunPlaywrightSubprocess(
    command: string,
    args: readonly string[],
    options: {
        Env: NodeJS.ProcessEnv;
        TimeoutMs: number;
        Cwd?: string;
        MaxBufferBytes?: number;
        KillGraceMs?: number;
        SignalHooks?: PlaywrightSignalHooks;
    },
): Promise<PlaywrightProcessResult> {
    const maxBufferBytes = options.MaxBufferBytes ?? PLAYWRIGHT_MAX_BUFFER_BYTES;
    const killGraceMs = options.KillGraceMs ?? PLAYWRIGHT_KILL_GRACE_MS;
    const signalHooks = options.SignalHooks ?? createDefaultSignalHooks();

    return new Promise((resolve) => {
        const child = spawn(command, [...args], {
            env: options.Env,
            cwd: options.Cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
        });

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let timedOut = false;
        let maxBufferStream: 'stdout' | 'stderr' | undefined;
        let pendingSignal: NodeJS.Signals | undefined;
        let reRaised = false;
        let settled = false;
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
        let killGraceTimer: ReturnType<typeof setTimeout> | undefined;
        let teardownGraceTimer: ReturnType<typeof setTimeout> | undefined;

        const forwardedSignals: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
        const signalHandlers = new Map<NodeJS.Signals, () => void>();
        const cleanupSignalHandlers = (): void => {
            for (const [sig, handler] of signalHandlers) {
                signalHooks.Off(sig, handler);
            }
            signalHandlers.clear();
        };

        const clearTimers = (): void => {
            if (timeoutTimer) {
                clearTimeout(timeoutTimer);
                timeoutTimer = undefined;
            }
            if (killGraceTimer) {
                clearTimeout(killGraceTimer);
                killGraceTimer = undefined;
            }
            if (teardownGraceTimer) {
                clearTimeout(teardownGraceTimer);
                teardownGraceTimer = undefined;
            }
        };

        const finalizeSignalTeardown = (): void => {
            if (reRaised || !pendingSignal) {
                return;
            }
            reRaised = true;
            const sig = pendingSignal;
            clearTimers();
            cleanupSignalHandlers();
            signalHooks.Reraise(sig);
        };

        const terminateGroup = (): void => {
            killProcessGroup(child.pid, 'SIGTERM');
            if (!killGraceTimer) {
                killGraceTimer = setTimeout(() => {
                    killProcessGroup(child.pid, 'SIGKILL');
                }, killGraceMs);
                killGraceTimer.unref?.();
            }
        };

        const finish = (result: PlaywrightProcessResult): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimers();
            if (pendingSignal) {
                resolve(result);
                finalizeSignalTeardown();
                return;
            }
            cleanupSignalHandlers();
            resolve(result);
        };

        const onParentSignal = (sig: NodeJS.Signals): void => {
            if (pendingSignal) {
                return;
            }
            pendingSignal = sig;
            if (timeoutTimer) {
                clearTimeout(timeoutTimer);
                timeoutTimer = undefined;
            }
            if (killGraceTimer) {
                clearTimeout(killGraceTimer);
                killGraceTimer = undefined;
            }
            if (!timedOut && !maxBufferStream) {
                killProcessGroup(child.pid, sig);
            }
            // Wait for child 'close' up to killGraceMs, then escalate to SIGKILL and re-raise.
            teardownGraceTimer = setTimeout(() => {
                killProcessGroup(child.pid, 'SIGKILL');
                finalizeSignalTeardown();
            }, killGraceMs);
        };
        for (const sig of forwardedSignals) {
            const handler = (): void => {
                onParentSignal(sig);
            };
            signalHandlers.set(sig, handler);
            signalHooks.On(sig, handler);
        }

        const appendChunk = (
            chunk: Buffer | string,
            target: Buffer[],
            stream: 'stdout' | 'stderr',
        ): void => {
            const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
            const current = stream === 'stdout' ? stdoutBytes : stderrBytes;
            if (current + buf.length > maxBufferBytes) {
                if (!maxBufferStream && !timedOut) {
                    maxBufferStream = stream;
                }
                const remaining = Math.max(0, maxBufferBytes - current);
                if (remaining > 0) {
                    target.push(buf.subarray(0, remaining));
                    if (stream === 'stdout') {
                        stdoutBytes += remaining;
                    } else {
                        stderrBytes += remaining;
                    }
                }
                terminateGroup();
                return;
            }
            target.push(buf);
            if (stream === 'stdout') {
                stdoutBytes += buf.length;
            } else {
                stderrBytes += buf.length;
            }
        };

        child.stdout?.on('data', (chunk: Buffer | string) => {
            appendChunk(chunk, stdoutChunks, 'stdout');
        });
        child.stderr?.on('data', (chunk: Buffer | string) => {
            appendChunk(chunk, stderrChunks, 'stderr');
        });

        if (options.TimeoutMs > 0) {
            timeoutTimer = setTimeout(() => {
                if (!maxBufferStream) {
                    timedOut = true;
                }
                terminateGroup();
            }, options.TimeoutMs);
        }

        child.on('error', (error) => {
            const errObj = error as NodeJS.ErrnoException;
            const exitCode = typeof errObj.code === 'number' ? errObj.code : null;
            const errorCode = typeof errObj.code === 'string' ? errObj.code : undefined;
            finish({
                ExitCode: exitCode,
                Stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                Stderr: Buffer.concat(stderrChunks).toString('utf8'),
                TimedOut: false,
                ErrorCode: errorCode,
                ErrorMessage: errObj.message,
            });
        });

        child.on('close', (code) => {
            const stdout = Buffer.concat(stdoutChunks).toString('utf8');
            const stderr = Buffer.concat(stderrChunks).toString('utf8');
            if (maxBufferStream) {
                killProcessGroup(child.pid, 'SIGKILL');
                finish({
                    ExitCode: code,
                    Stdout: stdout,
                    Stderr: stderr,
                    TimedOut: false,
                    ErrorCode: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
                    ErrorMessage: `${maxBufferStream} maxBuffer length exceeded (${maxBufferBytes} bytes)`,
                });
                return;
            }
            if (pendingSignal) {
                const fallbackCode = SIGNAL_EXIT_CODES[pendingSignal] ?? 143;
                const exitCode = code && code !== 0 ? code : fallbackCode;
                const tail = stderr.trim();
                finish({
                    ExitCode: exitCode,
                    Stdout: stdout,
                    Stderr: stderr,
                    TimedOut: false,
                    ErrorMessage: tail
                        ? `Playwright subprocess interrupted by ${pendingSignal}: ${tail}`
                        : `Playwright subprocess interrupted by ${pendingSignal}`,
                });
                return;
            }
            if (timedOut) {
                killProcessGroup(child.pid, 'SIGKILL');
                finish({
                    ExitCode: code,
                    Stdout: stdout,
                    Stderr: stderr,
                    TimedOut: true,
                    ErrorMessage: `Playwright subprocess timed out after ${options.TimeoutMs}ms`,
                });
                return;
            }
            finish({ ExitCode: code, Stdout: stdout, Stderr: stderr });
        });
    });
}

function defaultSubprocessRunner(
    command: string,
    args: readonly string[],
    options: { Env: NodeJS.ProcessEnv; TimeoutMs: number; Cwd?: string },
): Promise<PlaywrightProcessResult> {
    return RunPlaywrightSubprocess(command, args, options);
}

function normalizeConfig(raw: RawPlaywrightTestConfig): PlaywrightTestConfiguration {
    return {
        SpecPath: (raw.SpecPath ?? raw.specPath ?? '').trim(),
        ConfigPath: (raw.ConfigPath ?? raw.configPath)?.trim() || undefined,
        Cwd: (raw.Cwd ?? raw.cwd)?.trim() || undefined,
        Project: raw.Project ?? raw.project,
        BaseUrl: raw.BaseUrl ?? raw.baseUrl,
        WorldManifestPath: raw.WorldManifestPath ?? raw.worldManifestPath,
        Env: raw.Env ?? raw.env,
        TimeoutMs: raw.TimeoutMs ?? raw.timeoutMs ?? raw.maxExecutionTime,
        Grep: raw.Grep ?? raw.grep,
        Reporter: raw.Reporter ?? raw.reporter ?? DEFAULT_PLAYWRIGHT_REPORTER,
        AllowSkipped: raw.AllowSkipped ?? raw.allowSkipped,
        AllowedSkippedTitles: raw.AllowedSkippedTitles ?? raw.allowedSkippedTitles,
        RequireAllExecuted: raw.RequireAllExecuted ?? raw.requireAllExecuted,
        CertificationMode: raw.CertificationMode ?? raw.certificationMode,
        Tier: raw.Tier ?? raw.tier,
        MaxFlakyTests: raw.MaxFlakyTests ?? raw.maxFlakyTests,
    };
}

function isMissingBinaryStderr(proc: PlaywrightProcessResult): boolean {
    const combined = `${proc.Stderr}\n${proc.ErrorMessage ?? ''}`;
    return /Executable doesn't exist|command not found|not found: playwright|npx canceled due to missing packages|could not determine executable to run|cannot find package ['"]playwright['"]|ENOENT/i.test(combined);
}

function extractResultErrorMessage(result: PlaywrightJsonResult | undefined): string | undefined {
    if (!result) {
        return undefined;
    }
    if (result.error?.message) {
        return result.error.message;
    }
    const messages = (result.errors ?? [])
        .map(e => e.message)
        .filter((m): m is string => typeof m === 'string' && m.length > 0);
    return messages.length > 0 ? messages.join('\n') : undefined;
}

function collectAttachments(
    specTitle: string,
    result: PlaywrightJsonResult | undefined,
    outputs: TestRunOutputItem[],
): string[] {
    const paths: string[] = [];
    for (const att of result?.attachments ?? []) {
        if (!att.path) {
            continue;
        }
        paths.push(att.path);
        const nameLower = (att.name ?? '').toLowerCase();
        const isScreenshot = nameLower.includes('screenshot') || (att.contentType ?? '').startsWith('image/');
        outputs.push({
            outputTypeName: isScreenshot ? 'Screenshot' : 'Data',
            sequence: outputs.length + 1,
            name: att.name ?? `${specTitle} attachment`,
            description: `Playwright attachment for '${specTitle}'`,
            mimeType: att.contentType ?? 'application/octet-stream',
            metadata: {
                filePath: att.path,
                specTitle,
                artifactKind: nameLower.includes('trace') ? 'Trace' : (isScreenshot ? 'Screenshot' : 'Attachment'),
            },
        });
    }
    return paths;
}

function visitSuite(
    suite: PlaywrightJsonSuite,
    titlePrefix: readonly string[],
    acc: ParsedPlaywrightReport,
): void {
    const nextPrefix = suite.title ? [...titlePrefix, suite.title] : [...titlePrefix];
    for (const spec of suite.specs ?? []) {
        const specTitle = [...nextPrefix, spec.title ?? 'unnamed spec'].join(' > ');
        const tests = spec.tests ?? [];
        if (tests.length === 0) {
            continue;
        }
        for (const testCase of tests) {
            const results = testCase.results ?? [];
            const lastResult = results[results.length - 1];
            const attachmentPaths = collectAttachments(specTitle, lastResult, acc.Outputs);
            const rawStatus = testCase.status ?? lastResult?.status ?? (spec.ok ? 'expected' : 'unexpected');
            const isFlaky = rawStatus === 'flaky';
            const isSkipped = rawStatus === 'skipped';
            const isCleanPass = rawStatus === 'expected' || rawStatus === 'passed';
            const retryCount = Math.max(0, results.length - 1);

            if (isSkipped) {
                acc.Skipped += 1;
                acc.SkippedTitles.push(specTitle);
            } else if (isFlaky) {
                acc.Flaky += 1;
                acc.FlakyCount += 1;
                acc.FlakyTitles.push(specTitle);
            } else if (isCleanPass) {
                acc.Passed += 1;
            } else {
                acc.Failed += 1;
            }

            const errMessage = isCleanPass || isFlaky ? undefined : extractResultErrorMessage(lastResult);
            acc.OracleResults.push({
                oracleType: `playwright:${specTitle}`,
                passed: isCleanPass,
                score: isCleanPass ? 1 : 0,
                message: isSkipped
                    ? `Skipped: ${specTitle}`
                    : (isFlaky
                        ? `Flaky (passed on retry after ${retryCount} ${retryCount === 1 ? 'retry' : 'retries'}): ${specTitle}`
                        : (errMessage ?? `Passed: ${specTitle}`)),
                details: {
                    File: spec.file ?? suite.file,
                    Project: testCase.projectName,
                    DurationMs: lastResult?.duration ?? 0,
                    Flaky: isFlaky,
                    RetryCount: retryCount,
                    Skipped: isSkipped,
                    Attachments: attachmentPaths,
                },
            });
        }
    }
    for (const child of suite.suites ?? []) {
        visitSuite(child, nextPrefix, acc);
    }
}

/**
 * Parses Playwright JSON reporter stdout into structured counts, per-spec oracle
 * results, and attachment output entries.
 */
export function ParsePlaywrightJsonReport(stdout: string): ParsedPlaywrightReport | null {
    const trimmed = stdout.trim();
    if (!trimmed) {
        return null;
    }
    let parsed: PlaywrightJsonReport;
    try {
        parsed = JSON.parse(trimmed) as PlaywrightJsonReport;
    } catch {
        // Playwright occasionally prints banner lines before JSON; retry from first '{'
        const start = trimmed.indexOf('{');
        if (start === -1) {
            return null;
        }
        try {
            parsed = JSON.parse(trimmed.slice(start)) as PlaywrightJsonReport;
        } catch {
            return null;
        }
    }

    const report: ParsedPlaywrightReport = {
        Passed: 0,
        Failed: 0,
        Skipped: 0,
        Flaky: 0,
        FlakyCount: 0,
        SkippedTitles: [],
        FlakyTitles: [],
        DurationMs: typeof parsed.stats?.duration === 'number' ? Math.round(parsed.stats.duration) : 0,
        OracleResults: [],
        Outputs: [],
    };
    for (const suite of parsed.suites ?? []) {
        visitSuite(suite, [], report);
    }
    if (report.OracleResults.length === 0 && parsed.stats) {
        report.Passed = parsed.stats.expected ?? 0;
        report.Failed = parsed.stats.unexpected ?? 0;
        report.Skipped = parsed.stats.skipped ?? 0;
        report.Flaky = parsed.stats.flaky ?? 0;
        report.FlakyCount = report.Flaky;
    }
    return report;
}

function resolveReporterArg(reporter?: string): string {
    const trimmed = reporter?.trim();
    if (!trimmed) {
        return DEFAULT_PLAYWRIGHT_REPORTER;
    }
    const parts = trimmed.split(',').map((p) => p.trim()).filter(Boolean);
    if (!parts.includes(DEFAULT_PLAYWRIGHT_REPORTER)) {
        parts.push(DEFAULT_PLAYWRIGHT_REPORTER);
    }
    return parts.join(',');
}

/**
 * Builds the Playwright CLI argument vector without any shell string interpolation.
 * Always includes the `json` reporter so structured results can be parsed.
 */
export function BuildPlaywrightArgs(
    config: PlaywrightTestConfiguration,
    grep?: string,
    configPath?: string,
): string[] {
    const reporter = resolveReporterArg(config.Reporter);
    const args = ['playwright', 'test', config.SpecPath, `--reporter=${reporter}`];
    const resolvedConfigPath = configPath ?? config.ConfigPath;
    if (resolvedConfigPath) {
        args.push('--config', resolvedConfigPath);
    }
    if (config.Project) {
        args.push('--project', config.Project);
    }
    if (grep) {
        args.push('--grep', grep);
    }
    return args;
}

/**
 * Driver that executes existing Playwright specs (`*.spec.ts` / `*.spec.mjs`) and
 * maps the structured JSON report back into MemberJunction `DriverExecutionResult`.
 */
@RegisterClass(BaseTestDriver, 'PlaywrightTestDriver')
export class PlaywrightTestDriver extends BaseTestDriver {
    private subprocessRunner: PlaywrightSubprocessRunner = defaultSubprocessRunner;
    private pathExists: PlaywrightPathChecker = existsSync;
    private manifestLoader: PlaywrightManifestLoader = LoadWorldManifestFile;

    /** Override subprocess execution (primarily for unit tests). */
    public SetSubprocessRunner(runner: PlaywrightSubprocessRunner): void {
        this.subprocessRunner = runner;
    }

    /** Override filesystem existence check (primarily for unit tests). */
    public SetPathChecker(checker: PlaywrightPathChecker): void {
        this.pathExists = checker;
    }

    /** Override WorldManifest loader (primarily for unit tests). */
    public SetManifestLoader(loader: PlaywrightManifestLoader): void {
        this.manifestLoader = loader;
    }

    /** Timeout enforcement is handled directly on the spawned subprocess. */
    public override supportsCancellation(): boolean {
        return true;
    }

    /** Validate Playwright test configuration JSON before execution. */
    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const base = await super.Validate(test);
        if (!base.valid) {
            return base;
        }
        try {
            const config = normalizeConfig(this.parseConfig<RawPlaywrightTestConfig>(test));
            const errors: ValidationError[] = [...base.errors];
            if (!config.SpecPath) {
                errors.push({
                    category: 'configuration',
                    message: 'PlaywrightTestDriver requires Configuration.specPath',
                    field: 'Configuration.specPath',
                });
            }
            if (config.TimeoutMs !== undefined && (typeof config.TimeoutMs !== 'number' || config.TimeoutMs <= 0)) {
                errors.push({
                    category: 'configuration',
                    message: 'Configuration.timeoutMs must be a positive number',
                    field: 'Configuration.timeoutMs',
                });
            }
            if (config.AllowSkipped !== undefined && typeof config.AllowSkipped !== 'boolean') {
                errors.push({
                    category: 'configuration',
                    message: 'Configuration.allowSkipped must be a boolean',
                    field: 'Configuration.allowSkipped',
                });
            }
            if (config.AllowedSkippedTitles !== undefined && (!Array.isArray(config.AllowedSkippedTitles) || !config.AllowedSkippedTitles.every((t) => typeof t === 'string'))) {
                errors.push({
                    category: 'configuration',
                    message: 'Configuration.allowedSkippedTitles must be an array of strings',
                    field: 'Configuration.allowedSkippedTitles',
                });
            }
            if (config.RequireAllExecuted !== undefined && typeof config.RequireAllExecuted !== 'boolean') {
                errors.push({
                    category: 'configuration',
                    message: 'Configuration.requireAllExecuted must be a boolean',
                    field: 'Configuration.requireAllExecuted',
                });
            }
            if (config.CertificationMode !== undefined && typeof config.CertificationMode !== 'boolean') {
                errors.push({
                    category: 'configuration',
                    message: 'Configuration.certificationMode must be a boolean',
                    field: 'Configuration.certificationMode',
                });
            }
            if (config.MaxFlakyTests !== undefined && (typeof config.MaxFlakyTests !== 'number' || !Number.isInteger(config.MaxFlakyTests) || config.MaxFlakyTests < 0)) {
                errors.push({
                    category: 'configuration',
                    message: 'Configuration.maxFlakyTests must be a non-negative integer',
                    field: 'Configuration.maxFlakyTests',
                });
            }
            return { valid: errors.length === 0, errors, warnings: base.warnings };
        } catch (error) {
            return {
                valid: false,
                errors: [{
                    category: 'configuration',
                    message: error instanceof Error ? error.message : String(error),
                    field: 'Configuration',
                }],
                warnings: [],
            };
        }
    }

    /** Execute the configured Playwright spec safely via `spawn` with process-group termination and parse its JSON report. */
    public override async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const startedAt = Date.now();
        let config: PlaywrightTestConfiguration;
        try {
            config = normalizeConfig(this.parseConfig<RawPlaywrightTestConfig>(context.test));
        } catch (error) {
            return this.buildFailureResult(context, startedAt, 'Error', 'invalid-config', (error as Error).message);
        }

        if (!config.SpecPath) {
            return this.buildFailureResult(context, startedAt, 'Error', 'invalid-config', 'PlaywrightTestDriver requires specPath');
        }

        const resolved = await this.resolveVariables(config);
        if (!resolved.Ok) {
            return this.buildFailureResult(context, startedAt, 'Error', 'invalid-config', resolved.ErrorMessage);
        }

        const specCheckPath = resolved.Cwd && !isAbsolute(config.SpecPath)
            ? resolvePath(resolved.Cwd, config.SpecPath)
            : config.SpecPath;
        if (!this.pathExists(specCheckPath)) {
            return this.buildFailureResult(
                context,
                startedAt,
                'Failed',
                'missing-spec',
                `Playwright spec not found: '${specCheckPath}'`
            );
        }

        const timeoutMs = config.TimeoutMs ?? this.getEffectiveTimeout(context.test, { maxExecutionTime: DEFAULT_TEST_TIMEOUT_MS });
        const args = BuildPlaywrightArgs(config, resolved.Grep, resolved.ConfigPath);
        const npxArgs = ['--no-install', ...args];
        this.logToTestRun(context, 'info', `Executing npx ${npxArgs.join(' ')}`);

        const proc = await this.subprocessRunner('npx', npxArgs, {
            Env: resolved.Env,
            TimeoutMs: timeoutMs,
            Cwd: resolved.Cwd,
        });
        return this.mapProcessResult(context, startedAt, timeoutMs, config, proc);
    }

    private async resolveVariables(
        config: PlaywrightTestConfiguration,
    ): Promise<
        | { Ok: true; Env: NodeJS.ProcessEnv; Grep?: string; ConfigPath?: string; Cwd?: string }
        | { Ok: false; ErrorMessage: string }
    > {
        let manifest: WorldManifest | undefined;
        if (config.WorldManifestPath) {
            try {
                manifest = await this.manifestLoader(config.WorldManifestPath);
            } catch (error) {
                return {
                    Ok: false,
                    ErrorMessage: `Failed to load WorldManifest '${config.WorldManifestPath}': ${error instanceof Error ? error.message : String(error)}`,
                };
            }
        }

        const subst = (value: string): string => (manifest ? ResolveWorldVariables(value, manifest) : value);
        try {
            const env: NodeJS.ProcessEnv = { ...process.env };
            if (config.BaseUrl) {
                env.PW_BASE_URL = subst(config.BaseUrl);
            }
            for (const [key, val] of Object.entries(config.Env ?? {})) {
                env[key] = subst(val);
            }
            const grep = config.Grep ? subst(config.Grep) : undefined;
            const configPath = config.ConfigPath ? subst(config.ConfigPath) : undefined;
            const cwd = config.Cwd ? subst(config.Cwd) : undefined;
            return { Ok: true, Env: env, Grep: grep, ConfigPath: configPath, Cwd: cwd };
        } catch (error) {
            return {
                Ok: false,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    private mapProcessResult(
        context: DriverExecutionContext,
        startedAt: number,
        timeoutMs: number,
        config: PlaywrightTestConfiguration,
        proc: PlaywrightProcessResult,
    ): DriverExecutionResult {
        const elapsedMs = Math.max(0, Date.now() - startedAt);
        // Classify stdio maxBuffer overflow before timeout because Node also kills the child on overflow.
        if (proc.ErrorCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            return this.buildFailureResult(
                context,
                startedAt,
                'Error',
                'infra-error',
                `Playwright output exceeded maxBuffer for '${config.SpecPath}': ${proc.ErrorMessage ?? 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'}`
            );
        }
        if (proc.TimedOut) {
            return this.buildFailureResult(
                context,
                startedAt,
                'Timeout',
                'timeout',
                `Playwright spec '${config.SpecPath}' timed out after ${timeoutMs}ms`
            );
        }
        if (proc.ErrorCode === 'ENOENT') {
            return this.buildFailureResult(
                context,
                startedAt,
                'Failed',
                'missing-binary',
                `Playwright binary or browser unavailable: ${proc.ErrorMessage ?? proc.Stderr.trim()}`
            );
        }

        const report = ParsePlaywrightJsonReport(proc.Stdout);
        if (!report) {
            if (proc.ExitCode !== 0 && isMissingBinaryStderr(proc)) {
                return this.buildFailureResult(
                    context,
                    startedAt,
                    'Failed',
                    'missing-binary',
                    `Playwright binary or browser unavailable: ${proc.ErrorMessage ?? proc.Stderr.trim()}`
                );
            }
            const detail = proc.Stderr.trim() || proc.ErrorMessage || `exit code ${String(proc.ExitCode)}`;
            return this.buildFailureResult(
                context,
                startedAt,
                'Error',
                'infra-error',
                `Unable to parse Playwright JSON output: ${detail}`
            );
        }

        const outcome = this.evaluateReportOutcome(context, config, report, proc);

        return {
            targetType: PLAYWRIGHT_TARGET_TYPE,
            targetLogId: context.testRun.ID,
            status: outcome.Status,
            score: outcome.ExecutedCount === 0 ? 0 : report.Passed / outcome.ExecutedCount,
            oracleResults: report.OracleResults,
            passedChecks: report.Passed,
            failedChecks: report.Failed,
            totalChecks: outcome.ExecutedCount,
            skippedChecks: report.Skipped,
            durationMs: report.DurationMs > 0 ? report.DurationMs : elapsedMs,
            outputs: report.Outputs,
            failureClass: outcome.FailureClass,
            actualOutput: {
                specPath: config.SpecPath,
                flakyCount: report.FlakyCount,
                FlakyCount: report.FlakyCount,
                flakyTitles: report.FlakyTitles,
                unallowlistedSkippedCount: outcome.UnallowlistedSkippedCount,
                unallowlistedSkippedTitles: outcome.UnallowlistedSkippedTitles,
                exitCode: proc.ExitCode,
            },
            errorMessage: outcome.ErrorMessage,
        };
    }

    private isStrictMode(context: DriverExecutionContext, config: PlaywrightTestConfiguration): boolean {
        const suiteTier = context.suiteContext?.tier;
        return (
            config.RequireAllExecuted === true ||
            config.CertificationMode === true ||
            config.Tier?.toLowerCase() === 'lts' ||
            context.suiteContext?.certificationMode === true ||
            (typeof suiteTier === 'string' && suiteTier.toLowerCase() === 'lts') ||
            process.env.MJ_ESTATE_CERTIFICATION === '1'
        );
    }

    private evaluateReportOutcome(
        context: DriverExecutionContext,
        config: PlaywrightTestConfiguration,
        report: ParsedPlaywrightReport,
        proc: PlaywrightProcessResult,
    ): {
        Status: DriverExecutionResult['status'];
        ExecutedCount: number;
        FailureClass: string | undefined;
        ErrorMessage: string | undefined;
        UnallowlistedSkippedCount: number;
        UnallowlistedSkippedTitles: string[];
    } {
        const executedCount = report.Passed + report.Failed + report.FlakyCount;
        const strictMode = this.isStrictMode(context, config);
        const allowUnallowlistedSkipped = config.AllowSkipped ?? !strictMode;
        const maxFlakyTests = config.MaxFlakyTests ?? DEFAULT_MAX_FLAKY_TESTS;

        const allowedTitles = new Set((config.AllowedSkippedTitles ?? []).map((t) => t.trim()).filter(Boolean));
        const unallowlistedSkippedTitles = report.SkippedTitles.filter((title) => !allowedTitles.has(title));
        const unnamedSkippedCount = Math.max(0, report.Skipped - report.SkippedTitles.length);
        const unallowlistedSkippedCount = unallowlistedSkippedTitles.length + unnamedSkippedCount;

        if (report.Failed > 0 || (proc.ExitCode !== null && proc.ExitCode !== 0)) {
            return {
                Status: 'Failed',
                ExecutedCount: executedCount,
                FailureClass: 'assertion',
                ErrorMessage: proc.Stderr.trim() || undefined,
                UnallowlistedSkippedCount: unallowlistedSkippedCount,
                UnallowlistedSkippedTitles: unallowlistedSkippedTitles,
            };
        }

        if (executedCount === 0 && report.Skipped === 0) {
            return {
                Status: 'Failed',
                ExecutedCount: executedCount,
                FailureClass: 'empty-run',
                ErrorMessage: `Playwright reported 0 executed and 0 skipped tests for '${config.SpecPath}' (check --grep filter or spec path)`,
                UnallowlistedSkippedCount: unallowlistedSkippedCount,
                UnallowlistedSkippedTitles: unallowlistedSkippedTitles,
            };
        }

        if (unallowlistedSkippedCount > 0 && !allowUnallowlistedSkipped) {
            const detail = unallowlistedSkippedTitles.length > 0
                ? `: ${unallowlistedSkippedTitles.join(', ')}`
                : '';
            return {
                Status: 'Failed',
                ExecutedCount: executedCount,
                FailureClass: 'unallowlisted-skip',
                ErrorMessage: `Playwright reported ${unallowlistedSkippedCount} unallowlisted skipped ${unallowlistedSkippedCount === 1 ? 'test' : 'tests'}${detail}`,
                UnallowlistedSkippedCount: unallowlistedSkippedCount,
                UnallowlistedSkippedTitles: unallowlistedSkippedTitles,
            };
        }

        if (report.FlakyCount > maxFlakyTests) {
            const detail = report.FlakyTitles.length > 0
                ? `: ${report.FlakyTitles.join(', ')}`
                : '';
            return {
                Status: 'Failed',
                ExecutedCount: executedCount,
                FailureClass: 'flaky-limit-exceeded',
                ErrorMessage: `Playwright reported ${report.FlakyCount} flaky ${report.FlakyCount === 1 ? 'test' : 'tests'} (max allowed: ${maxFlakyTests})${detail}`,
                UnallowlistedSkippedCount: unallowlistedSkippedCount,
                UnallowlistedSkippedTitles: unallowlistedSkippedTitles,
            };
        }

        if (executedCount === 0 && report.Skipped > 0) {
            return {
                Status: 'Skipped',
                ExecutedCount: executedCount,
                FailureClass: undefined,
                ErrorMessage: undefined,
                UnallowlistedSkippedCount: unallowlistedSkippedCount,
                UnallowlistedSkippedTitles: unallowlistedSkippedTitles,
            };
        }

        return {
            Status: 'Passed',
            ExecutedCount: executedCount,
            FailureClass: undefined,
            ErrorMessage: undefined,
            UnallowlistedSkippedCount: unallowlistedSkippedCount,
            UnallowlistedSkippedTitles: unallowlistedSkippedTitles,
        };
    }

    private buildFailureResult(
        context: DriverExecutionContext,
        startedAt: number,
        status: DriverExecutionResult['status'],
        failureClass: string | undefined,
        message: string,
    ): DriverExecutionResult {
        this.logToTestRun(context, status === 'Passed' ? 'info' : 'error', message);
        const passed = status === 'Passed';
        return {
            targetType: PLAYWRIGHT_TARGET_TYPE,
            targetLogId: context.testRun.ID,
            status,
            score: passed ? 1 : 0,
            oracleResults: [{
                oracleType: `playwright:${failureClass ?? 'result'}`,
                passed,
                score: passed ? 1 : 0,
                message,
            }],
            passedChecks: passed ? 1 : 0,
            failedChecks: passed ? 0 : 1,
            totalChecks: 1,
            durationMs: Math.max(0, Date.now() - startedAt),
            failureClass,
            errorMessage: passed ? undefined : message,
        };
    }
}
