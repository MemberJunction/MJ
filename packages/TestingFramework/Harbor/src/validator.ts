import { ComputeBytesSha256, ComputeTaskDigestSha256 } from './digest.js';
import { ResolveHarborSecurityLimits, type HarborSecurityLimits } from './limits.js';
import { SanitizeBundleFiles } from './path-safety.js';
import { ParseHarborReward } from './reward-parser.js';
import { ParseTomlSafe, type TomlTable, type TomlValue } from './toml-parser.js';
import type {
    HarborBundleFile,
    HarborBundleFileSummary,
    HarborFileRole,
    HarborImportOptions,
    HarborNetworkPolicy,
    HarborRewardResult,
    HarborSandboxSection,
    HarborTaskManifest,
    HarborTaskSection,
    HarborValidationIssue,
    HarborValidationReport,
    HarborVerifierSection,
} from './types.js';

const PINNED_IMAGE_DIGEST_REGEX = /@sha256:[0-9a-f]{64}$/;
const SAFE_TASK_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const UPSTREAM_TASK_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

/**
 * Inertly validates an array of Harbor bundle files:
 * checks path traversal, duplicate names, file/size caps, `task.toml` schema,
 * `instruction.md` presence, pinned image digest, network isolation policy,
 * optional `reward.json`/`reward.txt`, and computes deterministic `taskDigestSha256`.
 *
 * Schema contract: accepts the MJ Contract C/S-1 manifest (`[task]`, `[sandbox]`,
 * `[verifier]`) and also maps common upstream Harbor `task.toml` sections
 * (`[metadata]`, `[agent].timeout_sec`, `[environment].docker_image`,
 * `[environment].network_mode`, `[environment].memory_mb`, `[environment].cpus`)
 * when Contract C `[sandbox]` / `[task]` fields are omitted.
 */
export function ValidateHarborBundleFiles(
    files: HarborBundleFile[],
    options?: HarborImportOptions,
): HarborValidationReport {
    const limits = ResolveHarborSecurityLimits(options?.Limits);
    const sanitized = SanitizeBundleFiles(files, limits);
    const issues: HarborValidationIssue[] = [...sanitized.Issues];

    const fileMap = new Map<string, HarborBundleFile>();
    for (const file of sanitized.Files) {
        fileMap.set(file.Path, file);
    }

    const manifest = loadAndValidateManifest(fileMap, limits, issues, options);
    validateRequiredInstruction(fileMap, issues);
    const reward = parseOptionalReward(fileMap, limits, issues, options?.RewardPassThreshold);

    const hasPinnedImage = Boolean(
        manifest?.Sandbox?.Image && PINNED_IMAGE_DIGEST_REGEX.test(manifest.Sandbox.Image),
    );
    const hasFatalPathErrors = sanitized.Issues.some(i => i.Severity === 'error');
    const taskDigestSha256 = hasFatalPathErrors
        ? null
        : ComputeTaskDigestSha256(sanitized.Files);

    const summaries = sanitized.Files.map(file =>
        summarizeBundleFile(file, limits, Boolean(options?.IncludePreviews)),
    );

    return {
        IsValid: !issues.some(issue => issue.Severity === 'error'),
        TaskDigestSha256: taskDigestSha256,
        Manifest: manifest,
        HasPinnedImage: hasPinnedImage,
        TotalBytes: sanitized.TotalBytes,
        FileCount: sanitized.Files.length,
        Issues: issues,
        Files: summaries,
        Reward: reward,
    };
}

function loadAndValidateManifest(
    fileMap: Map<string, HarborBundleFile>,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborTaskManifest | null {
    const manifestFile = fileMap.get('task.toml');
    if (!manifestFile) {
        issues.push({
            Severity: 'error',
            Code: 'MISSING_TASK_TOML',
            Message: 'Harbor bundle is missing required "task.toml" manifest.',
            Path: 'task.toml',
        });
        return null;
    }

    const text = Buffer.from(manifestFile.Content).toString('utf8');
    const parsed = ParseTomlSafe(text, limits);
    if (!parsed.Ok || !parsed.Data) {
        issues.push({
            Severity: 'error',
            Code: 'INVALID_TASK_TOML',
            Message: parsed.Error ?? 'Failed to parse task.toml.',
            Path: 'task.toml',
        });
        return null;
    }

    return extractManifest(parsed.Data, manifestFile.Content, limits, issues, options);
}

function extractManifest(
    doc: TomlTable,
    manifestBytes: Uint8Array,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborTaskManifest | null {
    const rawTask = getTable(doc, 'task');
    const rawMetadata = getTable(doc, 'metadata');
    const rawAgent = getTable(doc, 'agent');
    const rawSandbox = getTable(doc, 'sandbox');
    const rawEnvironment = getTable(doc, 'environment');
    const rawVerifier = getTable(doc, 'verifier');

    const hasUpstreamShape = Boolean(
        rawMetadata
        || rawAgent
        || rawEnvironment
        || rawVerifier
        || getString(doc, 'schema_version')
        || getString(doc, 'version'),
    );
    if (!rawTask && !hasUpstreamShape) {
        issues.push({
            Severity: 'error',
            Code: 'MISSING_TASK_SECTION',
            Message: 'task.toml must contain a [task] section (or upstream Harbor [metadata]/[environment]/[agent]/[verifier] sections).',
            Path: 'task.toml',
        });
        return null;
    }

    const task = extractTaskSection(doc, rawTask, rawMetadata, rawAgent, manifestBytes, limits, issues);
    if (!task) {
        return null;
    }

    const verifier = extractVerifierSection(rawVerifier, limits, issues);
    const sandbox = extractSandboxSection(rawSandbox, rawEnvironment, rawAgent, rawVerifier, issues, options);
    const metadata = extractMetadataSection(rawMetadata);

    const manifest: HarborTaskManifest = { Task: task, Sandbox: sandbox, Verifier: verifier, Metadata: metadata };
    enforceStrictSandboxPolicies(manifest, issues, options);
    return manifest;
}

function extractTaskSection(
    doc: TomlTable,
    raw: TomlTable | undefined,
    rawMetadata: TomlTable | undefined,
    rawAgent: TomlTable | undefined,
    manifestBytes: Uint8Array,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
): HarborTaskSection | null {
    const resolved = resolveTaskIdAndTitle(raw, rawMetadata, manifestBytes, issues);
    if (!resolved) {
        return null;
    }

    const timeoutSec = getNumber(raw, 'timeout_sec') ?? getNumber(rawAgent, 'timeout_sec');
    if (timeoutSec !== undefined) {
        validateTimeout(timeoutSec, 'timeout_sec', limits, issues);
    }

    return {
        Id: resolved.Id,
        Title: resolved.Title,
        Version: getString(raw, 'version') ?? getString(doc, 'version') ?? getString(doc, 'schema_version'),
        Difficulty: getString(raw, 'difficulty') ?? getString(rawMetadata, 'difficulty'),
        Category: getString(raw, 'category') ?? getString(rawMetadata, 'category'),
        TimeoutSec: timeoutSec,
        Tags: getStringArray(raw, 'tags') ?? getStringArray(rawMetadata, 'tags'),
    };
}

function resolveTaskIdAndTitle(
    raw: TomlTable | undefined,
    rawMetadata: TomlTable | undefined,
    manifestBytes: Uint8Array,
    issues: HarborValidationIssue[],
): { Id: string; Title?: string } | null {
    const explicitTitle = getString(raw, 'title') ?? getString(rawMetadata, 'title');

    const explicitId = getString(raw, 'id');
    if (explicitId !== undefined) {
        if (!SAFE_TASK_ID_REGEX.test(explicitId)) {
            issues.push({
                Severity: 'error',
                Code: 'INVALID_TASK_ID',
                Message: 'task.toml [task].id must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$.',
                Path: 'task.toml',
            });
            return null;
        }
        return { Id: explicitId, Title: explicitTitle };
    }

    const metaId = getString(rawMetadata, 'id') ?? getString(rawMetadata, 'task_id');
    if (metaId !== undefined) {
        if (!SAFE_TASK_ID_REGEX.test(metaId)) {
            issues.push({
                Severity: 'error',
                Code: 'INVALID_TASK_ID',
                Message: 'task.toml metadata task id must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$.',
                Path: 'task.toml',
            });
            return null;
        }
        return { Id: metaId, Title: explicitTitle };
    }

    const upstreamName = getString(raw, 'name') ?? getString(rawMetadata, 'name');
    if (upstreamName !== undefined) {
        if (SAFE_TASK_ID_REGEX.test(upstreamName)) {
            return { Id: upstreamName, Title: explicitTitle ?? upstreamName };
        }
        if (
            UPSTREAM_TASK_NAME_REGEX.test(upstreamName)
            && !upstreamName.includes('..')
            && !upstreamName.includes('//')
            && !upstreamName.startsWith('/')
            && !upstreamName.endsWith('/')
        ) {
            return {
                Id: upstreamName.replace(/\//g, '--'),
                Title: explicitTitle ?? upstreamName,
            };
        }
        issues.push({
            Severity: 'error',
            Code: 'INVALID_TASK_ID',
            Message: 'task.toml [task].name must match ^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$ without traversal segments.',
            Path: 'task.toml',
        });
        return null;
    }

    const shortDigest = ComputeBytesSha256(manifestBytes).slice('sha256:'.length, 'sha256:'.length + 12);
    const derivedId = `harbor-task-${shortDigest}`;
    issues.push({
        Severity: 'warning',
        Code: 'DERIVED_TASK_ID',
        Message: `Upstream Harbor manifest omits [task].id; derived deterministic ID "${derivedId}".`,
        Path: 'task.toml',
    });
    return { Id: derivedId, Title: explicitTitle };
}

function extractSandboxSection(
    raw: TomlTable | undefined,
    rawEnvironment: TomlTable | undefined,
    rawAgent: TomlTable | undefined,
    rawVerifier: TomlTable | undefined,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborSandboxSection | undefined {
    const verifierEnvMode = getString(rawVerifier, 'environment_mode');
    const hasPhaseNetworkOverride =
        getString(rawAgent, 'network_mode') !== undefined
        || getString(rawVerifier, 'network_mode') !== undefined;
    if (!raw && !rawEnvironment && verifierEnvMode === undefined && !hasPhaseNetworkOverride) {
        return undefined;
    }

    const image = getString(raw, 'image')
        ?? getString(rawEnvironment, 'docker_image')
        ?? getString(rawEnvironment, 'image');
    if (image && !PINNED_IMAGE_DIGEST_REGEX.test(image)) {
        issues.push({
            Severity: options?.RequirePinnedImage ? 'error' : 'warning',
            Code: 'IMAGE_NOT_DIGEST_PINNED',
            Message: `Sandbox image "${image}" is not pinned with @sha256:<64-hex>.`,
            Path: 'task.toml',
        });
    }

    const networkPolicy = resolveNetworkPolicy(raw, rawEnvironment, rawAgent, rawVerifier, issues, options);
    const allowLocalFallback = getBoolean(raw, 'allow_local_fallback');
    if (allowLocalFallback === true) {
        issues.push({
            Severity: 'error',
            Code: 'LOCAL_FALLBACK_FORBIDDEN',
            Message: 'allow_local_fallback = true is forbidden under Contract C policy.',
            Path: 'task.toml',
        });
    }

    const separateVerifier = getBoolean(raw, 'separate_verifier')
        ?? (verifierEnvMode === 'separate' ? true : verifierEnvMode === 'shared' ? false : undefined);

    return {
        Provider: getString(raw, 'provider'),
        Image: image,
        NetworkPolicy: networkPolicy,
        SeparateVerifier: separateVerifier,
        AllowLocalFallback: allowLocalFallback,
        MemoryMb: getNumber(raw, 'memory_mb') ?? getNumber(rawEnvironment, 'memory_mb'),
        CpuCount: getNumber(raw, 'cpu_count') ?? getNumber(rawEnvironment, 'cpus'),
    };
}

function enforceStrictSandboxPolicies(
    manifest: HarborTaskManifest,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): void {
    if (options?.RequirePinnedImage && !manifest.Sandbox?.Image) {
        issues.push({
            Severity: 'error',
            Code: 'IMAGE_NOT_DIGEST_PINNED',
            Message: 'Strict policy requires sandbox.image pinned with @sha256:<64-hex>, but no image was declared.',
            Path: 'task.toml',
        });
    }
    if (
        options?.RequireAirGappedNetwork
        && manifest.Sandbox?.NetworkPolicy === undefined
        && !issues.some(i => i.Code === 'INVALID_NETWORK_POLICY')
    ) {
        issues.push({
            Severity: 'error',
            Code: 'NETWORK_NOT_AIR_GAPPED',
            Message: 'Strict policy requires sandbox.network_policy = "none", but no network policy was declared.',
            Path: 'task.toml',
        });
    }
}

const NETWORK_POLICY_RANK: Readonly<Record<HarborNetworkPolicy, number>> = {
    none: 0,
    restricted: 1,
    allow: 2,
};

interface ResolvedPolicyEntry {
    Source: string;
    Policy: HarborNetworkPolicy;
}

function resolveNetworkPolicy(
    rawSandbox: TomlTable | undefined,
    rawEnvironment: TomlTable | undefined,
    rawAgent: TomlTable | undefined,
    rawVerifier: TomlTable | undefined,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborNetworkPolicy | undefined {
    const baseline = resolveBaselineNetworkPolicy(rawSandbox, rawEnvironment, issues);
    const agent = resolveUpstreamPhaseNetworkPolicy(rawAgent, 'agent', issues);
    const verifier = resolveUpstreamPhaseNetworkPolicy(rawVerifier, 'verifier', issues);

    const declared: ResolvedPolicyEntry[] = [];
    if (baseline) declared.push(baseline);
    if (agent) declared.push(agent);
    if (verifier) declared.push(verifier);

    if (declared.length === 0) {
        return undefined;
    }

    let effective = declared[0].Policy;
    for (const entry of declared) {
        if (NETWORK_POLICY_RANK[entry.Policy] > NETWORK_POLICY_RANK[effective]) {
            effective = entry.Policy;
        }
    }

    if (effective !== 'none') {
        const offendingSources = declared.filter(entry => entry.Policy !== 'none').map(entry => entry.Source);
        issues.push({
            Severity: options?.RequireAirGappedNetwork ? 'error' : 'warning',
            Code: 'NETWORK_NOT_AIR_GAPPED',
            Message: `Sandbox network policy is "${effective}" (${offendingSources.join(', ')}); Contract C recommends "none".`,
            Path: 'task.toml',
        });
    }

    // Fail closed when only one phase explicitly declares air-gapped networking and no baseline exists.
    if (!baseline && (!agent || !verifier) && effective === 'none') {
        return undefined;
    }

    return effective;
}

function resolveBaselineNetworkPolicy(
    rawSandbox: TomlTable | undefined,
    rawEnvironment: TomlTable | undefined,
    issues: HarborValidationIssue[],
): ResolvedPolicyEntry | undefined {
    const rawPolicy = getString(rawSandbox, 'network_policy');
    if (rawPolicy !== undefined) {
        if (rawPolicy === 'none' || rawPolicy === 'restricted' || rawPolicy === 'allow') {
            return { Source: `sandbox.network_policy="${rawPolicy}"`, Policy: rawPolicy };
        }
        issues.push({
            Severity: 'error',
            Code: 'INVALID_NETWORK_POLICY',
            Message: `Invalid sandbox network_policy "${rawPolicy}". Expected "none", "restricted", or "allow".`,
            Path: 'task.toml',
        });
        return undefined;
    }
    const envOverride = resolveUpstreamPhaseNetworkPolicy(rawEnvironment, 'environment', issues);
    if (envOverride) {
        return envOverride;
    }
    const allowInternet = getBoolean(rawEnvironment, 'allow_internet');
    if (allowInternet === false) {
        return { Source: 'environment.allow_internet=false', Policy: 'none' };
    }
    if (allowInternet === true) {
        return { Source: 'environment.allow_internet=true', Policy: 'allow' };
    }
    return undefined;
}

function resolveUpstreamPhaseNetworkPolicy(
    section: TomlTable | undefined,
    sectionName: 'environment' | 'agent' | 'verifier',
    issues: HarborValidationIssue[],
): ResolvedPolicyEntry | undefined {
    const rawMode = getString(section, 'network_mode');
    if (rawMode === undefined) {
        return undefined;
    }
    const normalized = normalizeUpstreamNetworkMode(rawMode, sectionName, issues);
    if (!normalized) {
        return undefined;
    }
    return { Source: `${sectionName}.network_mode="${rawMode}"`, Policy: normalized };
}

function normalizeUpstreamNetworkMode(
    rawMode: string,
    sectionName: 'environment' | 'agent' | 'verifier',
    issues: HarborValidationIssue[],
): HarborNetworkPolicy | undefined {
    if (rawMode === 'no-network' || rawMode === 'none') {
        return 'none';
    }
    if (rawMode === 'allowlist') {
        return 'restricted';
    }
    if (rawMode === 'public') {
        return 'allow';
    }
    issues.push({
        Severity: 'error',
        Code: 'INVALID_NETWORK_POLICY',
        Message: `Invalid ${sectionName} network_mode "${rawMode}". Expected "no-network", "none", "allowlist", or "public".`,
        Path: 'task.toml',
    });
    return undefined;
}

function extractVerifierSection(
    raw: TomlTable | undefined,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
): HarborVerifierSection | undefined {
    if (!raw) {
        return undefined;
    }
    const timeoutSec = getNumber(raw, 'timeout_sec');
    if (timeoutSec !== undefined) {
        validateTimeout(timeoutSec, 'verifier.timeout_sec', limits, issues);
    }
    return {
        Entrypoint: getString(raw, 'entrypoint'),
        TimeoutSec: timeoutSec,
        RewardPath: getString(raw, 'reward_path'),
    };
}

function extractMetadataSection(
    raw: TomlTable | undefined,
): Record<string, string | number | boolean> | undefined {
    if (!raw) {
        return undefined;
    }
    const result: Record<string, string | number | boolean> = Object.create(null) as Record<string, string | number | boolean>;
    for (const [key, val] of Object.entries(raw)) {
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
            result[key] = val;
        }
    }
    return result;
}

function validateTimeout(
    value: number,
    field: string,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
): void {
    if (!Number.isInteger(value) || value < limits.MinTimeoutSec || value > limits.MaxTimeoutSec) {
        issues.push({
            Severity: 'error',
            Code: 'INVALID_TIMEOUT',
            Message: `${field} must be an integer between ${limits.MinTimeoutSec} and ${limits.MaxTimeoutSec} seconds.`,
            Path: 'task.toml',
        });
    }
}

function validateRequiredInstruction(
    fileMap: Map<string, HarborBundleFile>,
    issues: HarborValidationIssue[],
): void {
    const instruction = fileMap.get('instruction.md');
    if (!instruction) {
        issues.push({
            Severity: 'error',
            Code: 'MISSING_INSTRUCTION_MD',
            Message: 'Harbor bundle is missing required "instruction.md".',
            Path: 'instruction.md',
        });
        return;
    }
    const text = Buffer.from(instruction.Content).toString('utf8').trim();
    if (text.length === 0) {
        issues.push({
            Severity: 'error',
            Code: 'EMPTY_INSTRUCTION_MD',
            Message: 'Harbor bundle "instruction.md" must not be empty.',
            Path: 'instruction.md',
        });
    }
}

function parseOptionalReward(
    fileMap: Map<string, HarborBundleFile>,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
    passThreshold?: number,
): HarborRewardResult | null {
    const rewardFile = fileMap.get('reward.json')
        ?? fileMap.get('logs/verifier/reward.json')
        ?? fileMap.get('reward.txt')
        ?? fileMap.get('logs/verifier/reward.txt');
    if (!rewardFile) {
        return null;
    }
    const content = Buffer.from(rewardFile.Content).toString('utf8');
    const parsed = ParseHarborReward(content, rewardFile.Path, { Limits: limits, PassThreshold: passThreshold });
    if (!parsed.Ok || !parsed.Reward) {
        issues.push({
            Severity: 'warning',
            Code: 'INVALID_REWARD_FILE',
            Message: parsed.Error ?? `Could not parse reward file "${rewardFile.Path}".`,
            Path: rewardFile.Path,
        });
        return null;
    }
    return parsed.Reward;
}

function summarizeBundleFile(
    file: HarborBundleFile,
    limits: HarborSecurityLimits,
    includePreviews: boolean,
): HarborBundleFileSummary {
    const summary: HarborBundleFileSummary = {
        Path: file.Path,
        Role: ClassifyHarborFileRole(file.Path),
        ByteSize: file.Content.byteLength,
        Sha256: ComputeBytesSha256(file.Content),
        IsTruncated: false,
    };
    if (includePreviews) {
        const text = Buffer.from(file.Content).toString('utf8');
        if (text.length > limits.MaxPreviewChars) {
            summary.TextPreview = text.slice(0, limits.MaxPreviewChars);
            summary.IsTruncated = true;
        } else {
            summary.TextPreview = text;
        }
    }
    return summary;
}

/** Classifies a relative bundle path into a logical Harbor file role. */
export function ClassifyHarborFileRole(relativePath: string): HarborFileRole {
    const lower = relativePath.toLowerCase();
    if (lower === 'task.toml') return 'manifest';
    if (lower === 'instruction.md') return 'instruction';
    if (lower.endsWith('reward.json') || lower.endsWith('reward.txt')) return 'reward';
    if (lower.startsWith('tests/')) return 'verifier';
    if (lower.startsWith('solution/')) return 'solution';
    if (lower.startsWith('environment/')) return 'environment';
    return 'other';
}

function getTable(table: TomlTable, key: string): TomlTable | undefined {
    const val = table[key];
    return typeof val === 'object' && val !== null && !Array.isArray(val) ? val : undefined;
}

function getString(table: TomlTable | undefined, key: string): string | undefined {
    if (!table) return undefined;
    const val = table[key] as TomlValue | undefined;
    return typeof val === 'string' ? val : undefined;
}

function getNumber(table: TomlTable | undefined, key: string): number | undefined {
    if (!table) return undefined;
    const val = table[key] as TomlValue | undefined;
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function getBoolean(table: TomlTable | undefined, key: string): boolean | undefined {
    if (!table) return undefined;
    const val = table[key] as TomlValue | undefined;
    return typeof val === 'boolean' ? val : undefined;
}

function getStringArray(table: TomlTable | undefined, key: string): string[] | undefined {
    if (!table) return undefined;
    const val = table[key] as TomlValue | undefined;
    if (!Array.isArray(val)) return undefined;
    return val.filter((item): item is string => typeof item === 'string');
}
