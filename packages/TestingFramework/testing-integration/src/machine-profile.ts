import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import type { DatabaseProviderBase } from '@memberjunction/core';

/** Bytes in one gibibyte (1024^3) for converting `os.totalmem()` to GB. */
const BYTES_PER_GB = 1024 * 1024 * 1024;
/** Decimal scale factor (10 = 1 decimal place) for rounding memory GB. */
const MEMORY_ROUND_SCALE = 10;
/** Decimal scale factor (100 = 2 decimal places) for rounding calibration durations in ms. */
const TIMING_ROUND_SCALE = 100;
/** Decimal scale factor (10000 = 4 decimal places) for rounding calibrated ratios. */
const RATIO_ROUND_SCALE = 10_000;
/** Floor in ms for calibration measurements so ratio denominators never divide by zero. */
const MIN_CALIBRATION_MS = 0.05;
/** Default deterministic tight compute-loop step count (~2-15ms across modern CPUs). */
const CPU_CALIBRATION_WORKLOAD_STEPS = 500_000;
/** Default unmeasured JIT warmup trials before recording CPU calibration samples. */
const DEFAULT_CALIBRATION_WARMUP_TRIALS = 2;
/** Default measured trials for CPU calibration median. */
const DEFAULT_CPU_CALIBRATION_TRIALS = 5;
/** Default measured trials for lightweight `SELECT 1` DB roundtrip median. */
const DEFAULT_DB_CALIBRATION_TRIALS = 5;
/** Divisor to average the two middle elements for an even-length median series. */
const PAIR_AVERAGE_DIVISOR = 2;
/** FNV-1a 32-bit offset basis used by the deterministic CPU calibration loop. */
const FNV_OFFSET_BASIS = 0x811c9dc5;
/** FNV-1a 32-bit prime multiplier used by the deterministic CPU calibration loop. */
const FNV_PRIME = 0x01000193;
/** Bitmask for mixing the loop counter into each byte step of the calibration hash. */
const BYTE_MASK = 0xff;
/** Default maximum number of sanitized fallback CPU model tokens included in a profile key. */
const FALLBACK_CPU_TOKEN_COUNT = 3;

/**
 * Recognized CI/CD provider identifiers captured in {@link MachineProfile}.
 */
export type PerfCIProvider =
    | 'github-actions'
    | 'gitlab-ci'
    | 'azure-pipelines'
    | 'circleci'
    | 'buildkite'
    | 'jenkins'
    | 'ci-generic'
    | 'local';

/**
 * Database engine family captured in {@link MachineProfile}.
 */
export type PerfDbEngine = 'sqlserver' | 'postgresql' | 'unknown';

/**
 * Database hosting topology captured in {@link MachineProfile}.
 */
export type PerfDbHostType = 'local-docker' | 'ci-container' | 'local-native' | 'remote' | 'unknown';

/**
 * Hardware and OS facts gathered during machine capability fingerprinting.
 */
export interface MachineHardwareInfo {
    CpuModel: string;
    Arch: string;
    PhysicalCores: number;
    LogicalCores: number;
    TotalMemoryGB: number;
    OsPlatform: string;
    OsRelease: string;
    NodeVersion: string;
}

/**
 * Structured machine, runtime, database, and same-run calibration fingerprint.
 * Used to key multi-machine baselines and normalize latency across hardware classes.
 */
export interface MachineProfile extends MachineHardwareInfo {
    MachineProfileKey: string;
    IsCI: boolean;
    CiProvider: PerfCIProvider;
    CiRunnerLabel: string;
    DbEngine: PerfDbEngine;
    DbVersion: string;
    DbHostType: PerfDbHostType;
    CpuCalibrationMs: number;
    DbRoundtripCalibrationMs?: number;
    CapturedAt: string;
}

/**
 * Minimum fields required to compute a deterministic {@link MachineProfile.MachineProfileKey}.
 */
export interface MachineProfileKeyInput {
    OsPlatform: string;
    Arch: string;
    CpuModel: string;
    PhysicalCores: number;
    LogicalCores: number;
    IsCI: boolean;
    CiProvider: PerfCIProvider;
    DbEngine: PerfDbEngine;
    DbVersion?: string;
}

/**
 * Options for {@link RunCpuCalibration}.
 */
export interface CpuCalibrationOptions {
    /** Iterations per calibration trial (default: 500,000). */
    Iterations?: number;
    /** Unmeasured warmup trials before recording samples (default: 2). */
    WarmupTrials?: number;
    /** Number of timed trials used to compute the median (default: 5). */
    Trials?: number;
    /** Optional high-resolution millisecond clock override for deterministic tests. */
    Clock?: () => number;
}

/**
 * Options for {@link RunDbRoundtripCalibration}.
 */
export interface DbCalibrationOptions {
    /** Unmeasured warmup `SELECT 1` calls (default: 1). */
    WarmupTrials?: number;
    /** Timed `SELECT 1` calls averaged via median (default: 5). */
    Trials?: number;
    /** Optional high-resolution millisecond clock override for deterministic tests. */
    Clock?: () => number;
}

/**
 * Options for {@link CaptureMachineProfile}.
 */
export interface CaptureMachineProfileOptions {
    /** Optional MJ database provider used to auto-detect engine, version, and DB roundtrip calibration. */
    Provider?: DatabaseProviderBase;
    /** Optional lightweight SQL executor used for `SELECT 1` calibration when no full provider is passed. */
    ExecuteSql?: (sql: string) => Promise<unknown>;
    /** Explicit database engine override (otherwise inferred from `Provider` or env). */
    DbEngine?: PerfDbEngine;
    /** Explicit database version override (otherwise probed from `Provider` or `'unknown'`). */
    DbVersion?: string;
    /** Database host name/IP used to classify `DbHostType` when not explicitly provided. */
    DbHost?: string;
    /** Explicit database host type override. */
    DbHostType?: PerfDbHostType;
    /** Skip the `SELECT 1` DB roundtrip probe even when a provider or SQL executor is available. */
    SkipDbCalibration?: boolean;
    /** Environment variable map override (defaults to `process.env`). */
    Env?: NodeJS.ProcessEnv;
    /** Injectable hardware facts override for deterministic unit testing. */
    HardwareOverride?: Partial<MachineHardwareInfo>;
    /** Tuning overrides for CPU and DB calibration loops. */
    CalibrationOptions?: {
        CpuIterations?: number;
        WarmupTrials?: number;
        Trials?: number;
        DbTrials?: number;
        Clock?: () => number;
    };
}

/** Sink preventing V8 from dead-code-eliminating the deterministic CPU calibration checksum. */
let calibrationChecksumSink = 0;

/**
 * Computes the statistical median of a non-empty numeric series without mutating the input array.
 */
export function ComputeMedian(values: readonly number[]): number {
    if (values.length === 0) {
        throw new Error('ComputeMedian requires at least one value');
    }
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / PAIR_AVERAGE_DIVISOR);
    if (sorted.length % PAIR_AVERAGE_DIVISOR === 1) {
        return sorted[mid];
    }
    return (sorted[mid - 1] + sorted[mid]) / PAIR_AVERAGE_DIVISOR;
}

/**
 * Computes an inclusive linear-interpolated percentile (e.g. `90` for P90) on a non-empty series.
 */
export function ComputePercentile(values: readonly number[], percentile: number): number {
    if (values.length === 0) {
        throw new Error('ComputePercentile requires at least one value');
    }
    const clamped = Math.max(0, Math.min(100, percentile));
    const sorted = [...values].sort((a, b) => a - b);
    if (sorted.length === 1) {
        return sorted[0];
    }
    const index = (clamped / 100) * (sorted.length - 1);
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    if (lower === upper) {
        return sorted[lower];
    }
    const weight = index - lower;
    return sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
}

/**
 * Computes a hardware-normalized latency ratio (`durationMs / cpuCalibrationMs`), guarded against
 * divide-by-zero by flooring the denominator at {@link MIN_CALIBRATION_MS}.
 * Rejects non-finite or negative inputs so invalid measurements fail closed.
 */
export function ComputeCalibratedRatio(durationMs: number, cpuCalibrationMs: number): number {
    if (!Number.isFinite(durationMs) || durationMs < 0) {
        throw new RangeError(`ComputeCalibratedRatio requires a finite non-negative durationMs (received ${String(durationMs)})`);
    }
    if (!Number.isFinite(cpuCalibrationMs) || cpuCalibrationMs < 0) {
        throw new RangeError(`ComputeCalibratedRatio requires a finite non-negative cpuCalibrationMs (received ${String(cpuCalibrationMs)})`);
    }
    const safeCalibration = Math.max(MIN_CALIBRATION_MS, cpuCalibrationMs);
    return Math.round((durationMs / safeCalibration) * RATIO_ROUND_SCALE) / RATIO_ROUND_SCALE;
}

/**
 * Runs a deterministic tight integer compute loop (FNV-1a mixing) across warmup + measured trials
 * and returns the median duration in milliseconds (floored at 0.05 ms).
 */
export function RunCpuCalibration(options?: CpuCalibrationOptions): number {
    const iterations = Math.max(1, options?.Iterations ?? CPU_CALIBRATION_WORKLOAD_STEPS);
    const warmup = Math.max(0, options?.WarmupTrials ?? DEFAULT_CALIBRATION_WARMUP_TRIALS);
    const trials = Math.max(1, options?.Trials ?? DEFAULT_CPU_CALIBRATION_TRIALS);
    const clock = options?.Clock ?? (() => performance.now());

    for (let w = 0; w < warmup; w++) {
        calibrationChecksumSink ^= executeDeterministicComputeLoop(iterations);
    }

    const samples: number[] = [];
    for (let t = 0; t < trials; t++) {
        const start = clock();
        calibrationChecksumSink ^= executeDeterministicComputeLoop(iterations);
        const elapsed = clock() - start;
        samples.push(Math.max(MIN_CALIBRATION_MS, elapsed));
    }

    return roundMs(ComputeMedian(samples));
}

/**
 * Measures lightweight database roundtrip latency by executing `SELECT 1` across warmup +
 * timed trials and returning the median duration in milliseconds.
 */
export async function RunDbRoundtripCalibration(
    executeSql: (sql: string) => Promise<unknown>,
    options?: DbCalibrationOptions
): Promise<number> {
    const warmup = Math.max(0, options?.WarmupTrials ?? 1);
    const trials = Math.max(1, options?.Trials ?? DEFAULT_DB_CALIBRATION_TRIALS);
    const clock = options?.Clock ?? (() => performance.now());

    for (let w = 0; w < warmup; w++) {
        await executeSql('SELECT 1 AS Probe');
    }

    const samples: number[] = [];
    for (let t = 0; t < trials; t++) {
        const start = clock();
        await executeSql('SELECT 1 AS Probe');
        const elapsed = clock() - start;
        samples.push(Math.max(MIN_CALIBRATION_MS, elapsed));
    }

    return roundMs(ComputeMedian(samples));
}

/**
 * Computes a deterministic, lowercase machine-class profile key so benchmarks are always
 * compared apples-to-apples against matching hardware + DB baselines.
 *
 * Examples:
 * - `darwin-arm64-apple-m5-16c-sqlserver22-local`
 * - `linux-x64-gha-4c-pg16-ci`
 */
export function ComputeMachineProfileKey(input: MachineProfileKeyInput): string {
    const osSlug = sanitizeSlugSegment(input.OsPlatform) || 'unknown';
    const archSlug = sanitizeSlugSegment(input.Arch) || 'unknown';
    const computeSlug = input.IsCI
        ? formatCiProviderSlug(input.CiProvider)
        : formatCpuModelSlug(input.CpuModel);
    const coreCount = Math.max(1, Math.round(input.PhysicalCores || input.LogicalCores || 1));
    const dbSlug = formatDbEngineSlug(input.DbEngine, input.DbVersion);
    const envSlug = input.IsCI ? 'ci' : 'local';

    return `${osSlug}-${archSlug}-${computeSlug}-${coreCount}c-${dbSlug}-${envSlug}`;
}

/**
 * Captures the full {@link MachineProfile} for the current host, CI environment, database
 * engine/topology, and same-run CPU (plus optional DB roundtrip) calibration.
 */
export async function CaptureMachineProfile(
    options?: CaptureMachineProfileOptions
): Promise<MachineProfile> {
    const env = options?.Env ?? process.env;
    const hardware = detectHardwareInfo(options?.HardwareOverride);
    const ci = detectCiEnvironment(env);
    const dbEngine = resolveDbEngine(options, env);
    const executeSql = resolveSqlExecutor(options);
    const dbVersion = await resolveDbVersion(options, dbEngine, executeSql);
    const dbHostType = resolveDbHostType(options, env, ci.IsCI, hardware.OsPlatform, dbEngine);

    const cpuCalibrationMs = RunCpuCalibration({
        Iterations: options?.CalibrationOptions?.CpuIterations,
        WarmupTrials: options?.CalibrationOptions?.WarmupTrials,
        Trials: options?.CalibrationOptions?.Trials,
        Clock: options?.CalibrationOptions?.Clock,
    });

    let dbRoundtripCalibrationMs: number | undefined;
    if (!options?.SkipDbCalibration && executeSql) {
        try {
            dbRoundtripCalibrationMs = await RunDbRoundtripCalibration(executeSql, {
                Trials: options?.CalibrationOptions?.DbTrials,
                Clock: options?.CalibrationOptions?.Clock,
            });
        } catch {
            // Best-effort calibration: a restricted connection should not block fingerprinting.
            dbRoundtripCalibrationMs = undefined;
        }
    }

    const machineProfileKey = ComputeMachineProfileKey({
        OsPlatform: hardware.OsPlatform,
        Arch: hardware.Arch,
        CpuModel: hardware.CpuModel,
        PhysicalCores: hardware.PhysicalCores,
        LogicalCores: hardware.LogicalCores,
        IsCI: ci.IsCI,
        CiProvider: ci.CiProvider,
        DbEngine: dbEngine,
        DbVersion: dbVersion,
    });

    return {
        ...hardware,
        MachineProfileKey: machineProfileKey,
        IsCI: ci.IsCI,
        CiProvider: ci.CiProvider,
        CiRunnerLabel: ci.CiRunnerLabel,
        DbEngine: dbEngine,
        DbVersion: dbVersion,
        DbHostType: dbHostType,
        CpuCalibrationMs: cpuCalibrationMs,
        ...(dbRoundtripCalibrationMs !== undefined ? { DbRoundtripCalibrationMs: dbRoundtripCalibrationMs } : {}),
        CapturedAt: new Date().toISOString(),
    };
}

function executeDeterministicComputeLoop(iterations: number): number {
    let hash = FNV_OFFSET_BASIS;
    for (let i = 0; i < iterations; i++) {
        hash ^= i & BYTE_MASK;
        hash = Math.imul(hash, FNV_PRIME);
    }
    return hash >>> 0;
}

function roundMs(value: number): number {
    return Math.round(value * TIMING_ROUND_SCALE) / TIMING_ROUND_SCALE;
}

function detectHardwareInfo(override?: Partial<MachineHardwareInfo>): MachineHardwareInfo {
    const cpus = os.cpus();
    const logicalCores = override?.LogicalCores ?? Math.max(1, cpus.length);
    const osPlatform = override?.OsPlatform ?? os.platform();
    const physicalCores = override?.PhysicalCores ?? detectPhysicalCores(osPlatform, logicalCores);
    const cpuModel = (override?.CpuModel ?? cpus[0]?.model ?? 'Unknown CPU').trim();
    const totalMemoryGB =
        override?.TotalMemoryGB ??
        Math.round((os.totalmem() / BYTES_PER_GB) * MEMORY_ROUND_SCALE) / MEMORY_ROUND_SCALE;

    return {
        CpuModel: cpuModel,
        Arch: override?.Arch ?? os.arch(),
        PhysicalCores: Math.max(1, physicalCores),
        LogicalCores: Math.max(1, logicalCores),
        TotalMemoryGB: totalMemoryGB,
        OsPlatform: osPlatform,
        OsRelease: override?.OsRelease ?? os.release(),
        NodeVersion: override?.NodeVersion ?? process.version,
    };
}

function detectPhysicalCores(osPlatform: string, logicalCores: number): number {
    if (osPlatform === 'darwin') {
        try {
            const raw = execFileSync('sysctl', ['-n', 'hw.physicalcpu'], { encoding: 'utf8' }).trim();
            const parsed = Number.parseInt(raw, 10);
            if (Number.isFinite(parsed) && parsed > 0) {
                return parsed;
            }
        } catch {
            // Fall through to logical core count when sysctl is unavailable.
        }
    } else if (osPlatform === 'linux') {
        const linuxPhysical = parseLinuxPhysicalCores();
        if (linuxPhysical !== undefined) {
            return linuxPhysical;
        }
    }
    return logicalCores;
}

function parseLinuxPhysicalCores(): number | undefined {
    try {
        const cpuinfo = fs.readFileSync('/proc/cpuinfo', 'utf8');
        const pairs = new Set<string>();
        let currentPhysicalId: string | undefined;
        let currentCoreId: string | undefined;

        for (const line of cpuinfo.split('\n')) {
            const trimmed = line.trim();
            if (trimmed.length === 0) {
                if (currentPhysicalId !== undefined && currentCoreId !== undefined) {
                    pairs.add(`${currentPhysicalId}:${currentCoreId}`);
                }
                currentPhysicalId = undefined;
                currentCoreId = undefined;
            } else if (trimmed.startsWith('physical id')) {
                currentPhysicalId = trimmed.split(':')[1]?.trim();
            } else if (trimmed.startsWith('core id')) {
                currentCoreId = trimmed.split(':')[1]?.trim();
            }
        }
        if (currentPhysicalId !== undefined && currentCoreId !== undefined) {
            pairs.add(`${currentPhysicalId}:${currentCoreId}`);
        }
        return pairs.size > 0 ? pairs.size : undefined;
    } catch {
        return undefined;
    }
}

function detectCiEnvironment(env: NodeJS.ProcessEnv): {
    IsCI: boolean;
    CiProvider: PerfCIProvider;
    CiRunnerLabel: string;
} {
    if (env.GITHUB_ACTIONS === 'true') {
        const label = env.ImageOS || env.RUNNER_NAME || env.RUNNER_OS || 'github-actions';
        return { IsCI: true, CiProvider: 'github-actions', CiRunnerLabel: label };
    }
    if (env.GITLAB_CI === 'true') {
        return { IsCI: true, CiProvider: 'gitlab-ci', CiRunnerLabel: env.CI_RUNNER_DESCRIPTION || 'gitlab-ci' };
    }
    if (env.TF_BUILD === 'True' || env.TF_BUILD === 'true') {
        return { IsCI: true, CiProvider: 'azure-pipelines', CiRunnerLabel: env.AGENT_NAME || 'azure-pipelines' };
    }
    if (env.CIRCLECI === 'true') {
        return { IsCI: true, CiProvider: 'circleci', CiRunnerLabel: env.CIRCLE_NODE_INDEX || 'circleci' };
    }
    if (env.BUILDKITE === 'true') {
        return { IsCI: true, CiProvider: 'buildkite', CiRunnerLabel: env.BUILDKITE_AGENT_NAME || 'buildkite' };
    }
    if (env.JENKINS_URL) {
        return { IsCI: true, CiProvider: 'jenkins', CiRunnerLabel: env.NODE_NAME || 'jenkins' };
    }
    if (env.CI === 'true' || env.CI === '1') {
        return { IsCI: true, CiProvider: 'ci-generic', CiRunnerLabel: env.RUNNER_NAME || 'ci' };
    }
    return { IsCI: false, CiProvider: 'local', CiRunnerLabel: 'local' };
}

function resolveDbEngine(
    options: CaptureMachineProfileOptions | undefined,
    env: NodeJS.ProcessEnv
): PerfDbEngine {
    if (options?.DbEngine) {
        return options.DbEngine;
    }
    const providerPlatform = options?.Provider?.PlatformKey;
    if (providerPlatform === 'sqlserver' || providerPlatform === 'postgresql') {
        return providerPlatform;
    }
    const envPlatform = (env.DB_PLATFORM ?? env.MJ_DB_PLATFORM ?? '').trim().toLowerCase();
    if (envPlatform === 'postgresql' || envPlatform === 'postgres' || envPlatform === 'pg') {
        return 'postgresql';
    }
    if (envPlatform === 'sqlserver' || envPlatform === 'mssql') {
        return 'sqlserver';
    }
    return 'unknown';
}

function resolveSqlExecutor(
    options: CaptureMachineProfileOptions | undefined
): ((sql: string) => Promise<unknown>) | undefined {
    if (options?.ExecuteSql) {
        return options.ExecuteSql;
    }
    if (options?.Provider) {
        const provider = options.Provider;
        return async (sql: string) => provider.ExecuteSQL(sql);
    }
    return undefined;
}

async function resolveDbVersion(
    options: CaptureMachineProfileOptions | undefined,
    dbEngine: PerfDbEngine,
    executeSql: ((sql: string) => Promise<unknown>) | undefined
): Promise<string> {
    if (options?.DbVersion) {
        return options.DbVersion;
    }
    if (!executeSql || dbEngine === 'unknown') {
        return 'unknown';
    }
    try {
        const query = dbEngine === 'postgresql' ? 'SELECT version() AS Version' : 'SELECT @@VERSION AS Version';
        const rows = await executeSql(query);
        return extractVersionFromRows(rows);
    } catch {
        return 'unknown';
    }
}

function extractVersionFromRows(rows: unknown): string {
    if (!Array.isArray(rows) || rows.length === 0) {
        return 'unknown';
    }
    const first = rows[0];
    if (first && typeof first === 'object') {
        const record = first as Record<string, unknown>;
        const raw = record.Version ?? record.version ?? Object.values(record)[0];
        if (typeof raw === 'string' && raw.trim().length > 0) {
            return raw.split('\n')[0].trim();
        }
    }
    return 'unknown';
}

function resolveDbHostType(
    options: CaptureMachineProfileOptions | undefined,
    env: NodeJS.ProcessEnv,
    isCI: boolean,
    osPlatform: string,
    dbEngine: PerfDbEngine
): PerfDbHostType {
    if (options?.DbHostType) {
        return options.DbHostType;
    }
    const envOverride = env.MJ_DB_HOST_TYPE as PerfDbHostType | undefined;
    if (
        envOverride === 'local-docker' ||
        envOverride === 'ci-container' ||
        envOverride === 'local-native' ||
        envOverride === 'remote'
    ) {
        return envOverride;
    }
    if (dbEngine === 'unknown') {
        return 'unknown';
    }
    const host = (options?.DbHost ?? env.DB_HOST ?? '').trim().toLowerCase();
    const isLocalHost = host === '' || host === 'localhost' || host === '127.0.0.1' || host === '::1';

    if (isCI) {
        return isLocalHost || !host.includes('.') ? 'ci-container' : 'remote';
    }
    if (!isLocalHost) {
        return 'remote';
    }
    if (env.MJ_DB_DOCKER === '1' || (osPlatform === 'darwin' && dbEngine === 'sqlserver')) {
        return 'local-docker';
    }
    return 'local-native';
}

function formatCiProviderSlug(provider: PerfCIProvider): string {
    switch (provider) {
        case 'github-actions':
            return 'gha';
        case 'gitlab-ci':
            return 'gitlab';
        case 'azure-pipelines':
            return 'azp';
        case 'circleci':
            return 'circleci';
        case 'buildkite':
            return 'buildkite';
        case 'jenkins':
            return 'jenkins';
        default:
            return 'ci';
    }
}

function formatCpuModelSlug(cpuModel: string): string {
    const trimmed = cpuModel.trim();
    const appleMatch = trimmed.match(/apple\s+(m\d+)(?:\s+(pro|max|ultra))?/i);
    if (appleMatch) {
        const gen = appleMatch[1].toLowerCase();
        const tier = appleMatch[2] ? `-${appleMatch[2].toLowerCase()}` : '';
        return `apple-${gen}${tier}`;
    }

    const amdEpycMatch = trimmed.match(/amd\s+epyc\s+(\w+)/i);
    if (amdEpycMatch) {
        return `amd-epyc-${amdEpycMatch[1].toLowerCase()}`;
    }

    const amdRyzenMatch = trimmed.match(/amd\s+ryzen\s+(\d+)/i);
    if (amdRyzenMatch) {
        return `amd-ryzen-${amdRyzenMatch[1]}`;
    }

    const lower = trimmed.toLowerCase();
    const intelIdx = lower.indexOf('intel');
    if (intelIdx >= 0) {
        const afterIntel = lower.slice(intelIdx + 'intel'.length);
        const coreIdx = afterIntel.indexOf('core');
        if (coreIdx >= 0) {
            const tierMatch = afterIntel.slice(coreIdx + 'core'.length).match(/\b(i\d|ultra(?:\s+\d|\d))/);
            if (tierMatch) {
                return `intel-${sanitizeSlugSegment(tierMatch[1])}`;
            }
        }
        if (afterIntel.includes('xeon')) {
            return 'intel-xeon';
        }
    }

    const atIdx = lower.indexOf('@');
    const withoutFreq = atIdx >= 0 ? lower.slice(0, atIdx) : lower;
    const tokens = withoutFreq
        .replace(/\(r\)|\(tm\)/g, '')
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length > 0 && t !== 'cpu' && t !== 'processor');

    return tokens.slice(0, FALLBACK_CPU_TOKEN_COUNT).join('-') || 'cpu';
}

function formatDbEngineSlug(dbEngine: PerfDbEngine, dbVersion?: string): string {
    if (dbEngine === 'unknown') {
        return 'nodb';
    }
    const ver = dbVersion ?? '';
    if (dbEngine === 'sqlserver') {
        if (/sql\s+azure|azure\s+sql/i.test(ver) || /\b12\.0\.2000\./.test(ver)) {
            return 'azuresql';
        }
        const explicitYearMatch = ver.match(/sql\s+server\s+20(\d{2})/i);
        if (explicitYearMatch) {
            return `sqlserver${explicitYearMatch[1]}`;
        }
        const majorMatch = ver.match(/\b(1[2-9])\.\d+/);
        if (majorMatch) {
            const yearMap: Record<string, string> = {
                '12': '14',
                '13': '16',
                '14': '17',
                '15': '19',
                '16': '22',
                '17': '25',
            };
            const mapped = yearMap[majorMatch[1]];
            return mapped ? `sqlserver${mapped}` : `sqlserver${majorMatch[1]}`;
        }
        return 'sqlserver';
    }
    const pgMajor = ver.match(/(?:postgresql\s+)?(\d{1,2})(?:\.\d+)?/i);
    return pgMajor ? `pg${pgMajor[1]}` : 'pg';
}

function sanitizeSlugSegment(raw: string): string {
    const collapsed = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
    let start = 0;
    let end = collapsed.length;
    while (start < end && collapsed[start] === '-') {
        start++;
    }
    while (end > start && collapsed[end - 1] === '-') {
        end--;
    }
    return collapsed.slice(start, end);
}
