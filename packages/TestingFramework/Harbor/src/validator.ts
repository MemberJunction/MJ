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

    return extractManifest(parsed.Data, limits, issues, options);
}

function extractManifest(
    doc: TomlTable,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborTaskManifest | null {
    const rawTask = getTable(doc, 'task');
    if (!rawTask) {
        issues.push({
            Severity: 'error',
            Code: 'MISSING_TASK_SECTION',
            Message: 'task.toml must contain a [task] section.',
            Path: 'task.toml',
        });
        return null;
    }

    const rawMetadata = getTable(doc, 'metadata');
    const rawAgent = getTable(doc, 'agent');
    const task = extractTaskSection(doc, rawTask, rawMetadata, rawAgent, limits, issues);
    if (!task) {
        return null;
    }

    const sandbox = extractSandboxSection(getTable(doc, 'sandbox'), getTable(doc, 'environment'), issues, options);
    const verifier = extractVerifierSection(getTable(doc, 'verifier'), limits, issues);
    const metadata = extractMetadataSection(rawMetadata);

    return { Task: task, Sandbox: sandbox, Verifier: verifier, Metadata: metadata };
}

function extractTaskSection(
    doc: TomlTable,
    raw: TomlTable,
    rawMetadata: TomlTable | undefined,
    rawAgent: TomlTable | undefined,
    limits: HarborSecurityLimits,
    issues: HarborValidationIssue[],
): HarborTaskSection | null {
    const id = getString(raw, 'id');
    if (!id || !SAFE_TASK_ID_REGEX.test(id)) {
        issues.push({
            Severity: 'error',
            Code: 'INVALID_TASK_ID',
            Message: 'task.toml [task].id must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$.',
            Path: 'task.toml',
        });
        return null;
    }

    const timeoutSec = getNumber(raw, 'timeout_sec') ?? getNumber(rawAgent, 'timeout_sec');
    if (timeoutSec !== undefined) {
        validateTimeout(timeoutSec, 'timeout_sec', limits, issues);
    }

    return {
        Id: id,
        Title: getString(raw, 'title') ?? getString(rawMetadata, 'title'),
        Version: getString(raw, 'version') ?? getString(doc, 'version') ?? getString(doc, 'schema_version'),
        Difficulty: getString(raw, 'difficulty') ?? getString(rawMetadata, 'difficulty'),
        Category: getString(raw, 'category') ?? getString(rawMetadata, 'category'),
        TimeoutSec: timeoutSec,
        Tags: getStringArray(raw, 'tags') ?? getStringArray(rawMetadata, 'tags'),
    };
}

function extractSandboxSection(
    raw: TomlTable | undefined,
    rawEnvironment: TomlTable | undefined,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborSandboxSection | undefined {
    if (!raw && !rawEnvironment) {
        return undefined;
    }

    const image = getString(raw, 'image') ?? getString(rawEnvironment, 'docker_image');
    if (image && !PINNED_IMAGE_DIGEST_REGEX.test(image)) {
        issues.push({
            Severity: options?.RequirePinnedImage ? 'error' : 'warning',
            Code: 'IMAGE_NOT_DIGEST_PINNED',
            Message: `Sandbox image "${image}" is not pinned with @sha256:<64-hex>.`,
            Path: 'task.toml',
        });
    }

    const networkPolicy = resolveNetworkPolicy(raw, rawEnvironment, issues, options);
    const allowLocalFallback = getBoolean(raw, 'allow_local_fallback');
    if (allowLocalFallback === true) {
        issues.push({
            Severity: 'error',
            Code: 'LOCAL_FALLBACK_FORBIDDEN',
            Message: 'allow_local_fallback = true is forbidden under Contract C policy.',
            Path: 'task.toml',
        });
    }

    return {
        Provider: getString(raw, 'provider'),
        Image: image,
        NetworkPolicy: networkPolicy,
        SeparateVerifier: getBoolean(raw, 'separate_verifier'),
        AllowLocalFallback: allowLocalFallback,
        MemoryMb: getNumber(raw, 'memory_mb') ?? getNumber(rawEnvironment, 'memory_mb'),
        CpuCount: getNumber(raw, 'cpu_count') ?? getNumber(rawEnvironment, 'cpus'),
    };
}

function resolveNetworkPolicy(
    rawSandbox: TomlTable | undefined,
    rawEnvironment: TomlTable | undefined,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborNetworkPolicy | undefined {
    const rawPolicy = getString(rawSandbox, 'network_policy');
    if (rawPolicy !== undefined) {
        return validateNetworkPolicyValue(rawPolicy, issues, options);
    }
    const rawMode = getString(rawEnvironment, 'network_mode');
    if (rawMode === undefined) {
        return undefined;
    }
    if (rawMode === 'none') return 'none';
    if (rawMode === 'allowlist') {
        return validateNetworkPolicyValue('restricted', issues, options);
    }
    if (rawMode === 'public') {
        return validateNetworkPolicyValue('allow', issues, options);
    }
    issues.push({
        Severity: 'error',
        Code: 'INVALID_NETWORK_POLICY',
        Message: `Invalid environment network_mode "${rawMode}". Expected "none", "allowlist", or "public".`,
        Path: 'task.toml',
    });
    return undefined;
}

function validateNetworkPolicyValue(
    rawPolicy: string,
    issues: HarborValidationIssue[],
    options?: HarborImportOptions,
): HarborNetworkPolicy | undefined {
    if (rawPolicy === 'none' || rawPolicy === 'restricted' || rawPolicy === 'allow') {
        if (rawPolicy !== 'none') {
            issues.push({
                Severity: options?.RequireAirGappedNetwork ? 'error' : 'warning',
                Code: 'NETWORK_NOT_AIR_GAPPED',
                Message: `Sandbox network_policy is "${rawPolicy}"; Contract C recommends "none".`,
                Path: 'task.toml',
            });
        }
        return rawPolicy;
    }
    issues.push({
        Severity: 'error',
        Code: 'INVALID_NETWORK_POLICY',
        Message: `Invalid sandbox network_policy "${rawPolicy}". Expected "none", "restricted", or "allow".`,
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
