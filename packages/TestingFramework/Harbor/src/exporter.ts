import * as fs from 'node:fs';
import * as path from 'node:path';
import { ComputeTaskDigestSha256 } from './digest.js';
import { ResolveHarborSecurityLimits, type HarborSecurityLimits } from './limits.js';
import { IsPathContained, NormalizeBundlePath, SanitizeBundleFiles } from './path-safety.js';
import { SerializeTomlSafe, type TomlTable } from './toml-parser.js';
import type {
    HarborBundleFile,
    HarborExportInput,
    HarborTaskBundle,
    HarborTaskManifest,
    HarborValidationIssue,
    HarborVerifierSection,
} from './types.js';
import { ValidateHarborBundleFiles } from './validator.js';

const MS_PER_SECOND = 1000; // Conversion factor from milliseconds to seconds
const DEFAULT_EXPORT_VERSION = '1.0.0'; // Default Harbor manifest version emitted when unset
const EXPORT_FILE_MODE = 0o644; // Non-executable owner-writable regular file permissions for exported files
const IMPORT_NAME_PREFIX = 'Harbor: '; // Prefix added by BuildMJTestMapping when creating MJ: Tests.Name

/**
 * Exports an `MJ: Tests` configuration mapping back into a deterministic,
 * canonically sorted, inert Harbor task bundle with computed `taskDigestSha256`.
 *
 * Note: Exporting from an imported mapping JSON reconstructs manifest and
 * instruction metadata only — it does **not** carry the original bundle's files
 * (such as verifier scripts, environment assets, or extra files). Warnings are
 * emitted in `Warnings` when a declared verifier entrypoint is missing from the
 * exported files or when the computed digest differs from
 * `Configuration.harbor.taskDigestSha256`.
 */
export function ExportHarborBundle(
    input: HarborExportInput,
    limitOverrides?: Partial<HarborSecurityLimits>,
): HarborTaskBundle {
    const limits = ResolveHarborSecurityLimits(limitOverrides);
    const harborConfig = input.Configuration.harbor;
    if (!harborConfig || !harborConfig.taskId) {
        throw new Error('Cannot export Harbor bundle: Configuration.harbor.taskId is required.');
    }

    const timeoutSec = harborConfig.timeoutSec
        ?? (input.MaxExecutionTimeMS ? Math.max(1, Math.round(input.MaxExecutionTimeMS / MS_PER_SECOND)) : undefined);

    const manifest: HarborTaskManifest = {
        Task: {
            Id: harborConfig.taskId,
            Title: resolveExportTitle(input, harborConfig.taskId),
            Version: input.Version ?? DEFAULT_EXPORT_VERSION,
            Difficulty: input.Difficulty,
            Category: input.Category,
            TimeoutSec: timeoutSec,
            Tags: input.Tags,
        },
        Sandbox: {
            Provider: 'Substrate',
            Image: harborConfig.imageDigest,
            NetworkPolicy: input.NetworkPolicy ?? 'none',
            SeparateVerifier: true,
            AllowLocalFallback: false,
        },
        Verifier: resolveExportVerifier(input),
    };

    const rawFiles = assembleExportFiles(input, manifest);
    const sanitized = SanitizeBundleFiles(rawFiles, limits);
    const sanitizeErrors = sanitized.Issues.filter(i => i.Severity === 'error');
    if (sanitizeErrors.length > 0) {
        throw new Error(`Exported Harbor bundle failed validation (${sanitizeErrors[0].Code}): ${sanitizeErrors[0].Message}`);
    }

    const report = ValidateHarborBundleFiles(sanitized.Files, { Limits: limits });
    const validationErrors = report.Issues.filter(i => i.Severity === 'error');
    if (!report.IsValid || validationErrors.length > 0) {
        const first = validationErrors[0];
        throw new Error(
            first
                ? `Exported Harbor bundle failed validation (${first.Code}): ${first.Message}`
                : 'Exported Harbor bundle failed validation.',
        );
    }

    const computedDigest = report.TaskDigestSha256 ?? ComputeTaskDigestSha256(sanitized.Files);
    const warnings = collectExportWarnings(
        manifest,
        sanitized.Files,
        computedDigest,
        harborConfig.taskDigestSha256,
        limits,
    );

    return {
        Manifest: manifest,
        TaskDigestSha256: computedDigest,
        Files: sanitized.Files,
        TotalBytes: sanitized.TotalBytes,
        Warnings: warnings,
    };
}

/**
 * Safely writes an exported {@link HarborTaskBundle} to a new or empty target directory,
 * refusing non-empty directories, symlink directories, dangling/existing symlink targets,
 * hardlinks, path escapes, and files exceeding security limits.
 *
 * Never deletes or modifies pre-existing files or subdirectories. Writing to a new or
 * empty directory guarantees re-validating the output produces the exact
 * `bundle.TaskDigestSha256`.
 */
export function WriteHarborBundleToDirectory(
    bundle: HarborTaskBundle,
    outputDirectory: string,
    limitOverrides?: Partial<HarborSecurityLimits>,
): void {
    const limits = ResolveHarborSecurityLimits(limitOverrides);
    const sanitized = SanitizeBundleFiles(bundle.Files, limits);
    const errors = sanitized.Issues.filter(i => i.Severity === 'error');
    if (errors.length > 0) {
        throw new Error(`Refusing to write unsafe Harbor bundle: ${errors[0].Message}`);
    }

    ensureSafeOutputDirectory(outputDirectory);
    const canonicalRoot = fs.realpathSync(outputDirectory);

    // Pre-validate every destination path before checking emptiness or creating files so
    // symlink/hardlink attacks on target paths fail loudly with explicit reasons.
    const plannedTargets = sanitized.Files.map(file => {
        const norm = NormalizeBundlePath(file.Path, limits);
        if (!norm.Ok || !norm.NormalizedPath) {
            throw new Error(norm.Issue?.Message ?? `Invalid bundle path "${file.Path}".`);
        }
        const targetPath = path.join(canonicalRoot, norm.NormalizedPath);
        if (!IsPathContained(canonicalRoot, targetPath)) {
            throw new Error(`Refusing to write outside target directory: "${norm.NormalizedPath}".`);
        }
        assertSafeTargetChain(canonicalRoot, norm.NormalizedPath, targetPath);
        return { NormalizedPath: norm.NormalizedPath, TargetPath: targetPath, Content: file.Content };
    });

    assertDirectoryIsEmpty(canonicalRoot, outputDirectory);

    for (const target of plannedTargets) {
        ensureSafeParentDirectories(canonicalRoot, target.NormalizedPath);
        writeFileSafelyNoFollow(canonicalRoot, target.TargetPath, target.NormalizedPath, target.Content);
    }
}

function assertDirectoryIsEmpty(canonicalRoot: string, displayDirectory: string): void {
    const existingEntries = fs.readdirSync(canonicalRoot);
    if (existingEntries.length > 0) {
        throw new Error(
            `Refusing to export into non-empty directory "${displayDirectory}". ` +
            `Choose a new or empty directory; no existing files were modified or deleted.`,
        );
    }
}

function collectExportWarnings(
    manifest: HarborTaskManifest,
    files: HarborBundleFile[],
    computedDigest: string,
    sourceDigest: string | undefined,
    limits: HarborSecurityLimits,
): HarborValidationIssue[] {
    const warnings: HarborValidationIssue[] = [];
    const declaredEntrypoint = manifest.Verifier?.Entrypoint;
    if (declaredEntrypoint) {
        const normalized = NormalizeBundlePath(declaredEntrypoint, limits);
        const expectedPath = normalized.Ok && normalized.NormalizedPath
            ? normalized.NormalizedPath
            : declaredEntrypoint;
        if (!files.some(file => file.Path === expectedPath)) {
            warnings.push({
                Severity: 'warning',
                Code: 'MISSING_VERIFIER_ENTRYPOINT',
                Path: expectedPath,
                Message: `Declared verifier entrypoint "${expectedPath}" is not among the exported files. Exporting from a mapping JSON does not carry the original bundle's files; provide VerifierScript or AdditionalFiles to include it.`,
            });
        }
    }
    if (sourceDigest && sourceDigest !== computedDigest) {
        warnings.push({
            Severity: 'warning',
            Code: 'SOURCE_DIGEST_MISMATCH',
            Message: `Exported bundle digest (${computedDigest}) does not match source taskDigestSha256 (${sourceDigest}). Exporting from a mapping JSON does not carry the original bundle's files.`,
        });
    }
    return warnings;
}

function resolveExportTitle(input: HarborExportInput, taskId: string): string | undefined {
    if (input.Title !== undefined) {
        const trimmed = input.Title.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    if (input.Name.startsWith(IMPORT_NAME_PREFIX)) {
        const stripped = input.Name.slice(IMPORT_NAME_PREFIX.length).trim();
        if (stripped.length === 0 || stripped === taskId) {
            return undefined;
        }
        return stripped;
    }
    return input.Name;
}

function resolveExportVerifier(input: HarborExportInput): HarborVerifierSection | undefined {
    if (input.Verifier) {
        const entrypoint = input.Verifier.Entrypoint
            ?? (input.VerifierScript !== undefined ? 'tests/test.sh' : undefined);
        const timeoutSec = input.Verifier.TimeoutSec;
        const rewardPath = input.Verifier.RewardPath;
        if (entrypoint !== undefined || timeoutSec !== undefined || rewardPath !== undefined) {
            return {
                ...(entrypoint !== undefined ? { Entrypoint: entrypoint } : {}),
                ...(timeoutSec !== undefined ? { TimeoutSec: timeoutSec } : {}),
                ...(rewardPath !== undefined ? { RewardPath: rewardPath } : {}),
            };
        }
    }
    if (input.VerifierScript !== undefined) {
        return { Entrypoint: 'tests/test.sh', RewardPath: 'logs/verifier/reward.json' };
    }
    return undefined;
}

function assembleExportFiles(
    input: HarborExportInput,
    manifest: HarborTaskManifest,
): HarborBundleFile[] {
    const files: HarborBundleFile[] = [
        {
            Path: 'task.toml',
            Content: new TextEncoder().encode(serializeManifestToToml(manifest)),
        },
        {
            Path: 'instruction.md',
            Content: new TextEncoder().encode(buildInstructionMarkdown(input, manifest)),
        },
    ];

    if (input.VerifierScript !== undefined) {
        files.push({
            Path: manifest.Verifier?.Entrypoint ?? 'tests/test.sh',
            Content: new TextEncoder().encode(input.VerifierScript),
        });
    }
    if (input.Reward) {
        const rewardPayload = JSON.stringify(
            {
                taskId: input.Reward.TaskId ?? manifest.Task.Id,
                sandboxProvider: input.Reward.SandboxProvider ?? 'Substrate',
                networkPolicy: input.Reward.NetworkPolicy ?? manifest.Sandbox?.NetworkPolicy ?? 'none',
                aggregate: input.Reward.Aggregate,
                passed: input.Reward.Passed,
                subscores: input.Reward.Subscores,
            },
            null,
            2,
        );
        files.push({
            Path: 'reward.json',
            Content: new TextEncoder().encode(`${rewardPayload}\n`),
        });
    }
    if (input.AdditionalFiles) {
        files.push(...input.AdditionalFiles);
    }
    return files;
}

function serializeManifestToToml(manifest: HarborTaskManifest): string {
    const taskTable: TomlTable = {
        id: manifest.Task.Id,
    };
    if (manifest.Task.Title) taskTable.title = manifest.Task.Title;
    if (manifest.Task.Version) taskTable.version = manifest.Task.Version;
    if (manifest.Task.Difficulty) taskTable.difficulty = manifest.Task.Difficulty;
    if (manifest.Task.Category) taskTable.category = manifest.Task.Category;
    if (manifest.Task.TimeoutSec !== undefined) taskTable.timeout_sec = manifest.Task.TimeoutSec;
    if (manifest.Task.Tags && manifest.Task.Tags.length > 0) taskTable.tags = manifest.Task.Tags;

    const doc: TomlTable = { task: taskTable };
    if (manifest.Sandbox) {
        const sandboxTable: TomlTable = {};
        if (manifest.Sandbox.Provider) sandboxTable.provider = manifest.Sandbox.Provider;
        if (manifest.Sandbox.NetworkPolicy) sandboxTable.network_policy = manifest.Sandbox.NetworkPolicy;
        if (manifest.Sandbox.Image) sandboxTable.image = manifest.Sandbox.Image;
        if (manifest.Sandbox.SeparateVerifier !== undefined) {
            sandboxTable.separate_verifier = manifest.Sandbox.SeparateVerifier;
        }
        if (manifest.Sandbox.AllowLocalFallback !== undefined) {
            sandboxTable.allow_local_fallback = manifest.Sandbox.AllowLocalFallback;
        }
        doc.sandbox = sandboxTable;
    }
    if (manifest.Verifier) {
        const verifierTable: TomlTable = {};
        if (manifest.Verifier.Entrypoint) verifierTable.entrypoint = manifest.Verifier.Entrypoint;
        if (manifest.Verifier.TimeoutSec !== undefined) verifierTable.timeout_sec = manifest.Verifier.TimeoutSec;
        if (manifest.Verifier.RewardPath) verifierTable.reward_path = manifest.Verifier.RewardPath;
        doc.verifier = verifierTable;
    }
    return SerializeTomlSafe(doc);
}

function buildInstructionMarkdown(input: HarborExportInput, manifest: HarborTaskManifest): string {
    if (input.InstructionMarkdown && input.InstructionMarkdown.trim().length > 0) {
        return input.InstructionMarkdown;
    }
    const body = input.Description?.trim() || 'Complete the benchmark task described by this specification.';
    return `# Harbor Task: ${manifest.Task.Id}\n\n${body}\n`;
}

function ensureSafeOutputDirectory(outputDirectory: string): void {
    const stat = lstatSafe(outputDirectory);
    if (stat) {
        if (stat.isSymbolicLink()) {
            throw new Error(`Refusing to export into symlink directory "${outputDirectory}".`);
        }
        if (!stat.isDirectory()) {
            throw new Error(`Export destination "${outputDirectory}" exists and is not a directory.`);
        }
        return;
    }
    fs.mkdirSync(outputDirectory, { recursive: true });
}

function assertSafeTargetChain(canonicalRoot: string, normalizedPath: string, targetPath: string): void {
    const segments = normalizedPath.split('/');
    let currentPath = canonicalRoot;
    for (let i = 0; i < segments.length - 1; i++) {
        const partialRel = segments.slice(0, i + 1).join('/');
        currentPath = path.join(currentPath, segments[i]);
        const stat = lstatSafe(currentPath);
        if (!stat) {
            break;
        }
        if (stat.isSymbolicLink()) {
            throw new Error(`Refusing to traverse symlink directory "${partialRel}".`);
        }
        if (!stat.isDirectory()) {
            throw new Error(`Refusing to write through non-directory "${partialRel}".`);
        }
        const realCurrent = fs.realpathSync(currentPath);
        if (!IsPathContained(canonicalRoot, realCurrent)) {
            throw new Error(`Refusing to write outside target directory via "${partialRel}".`);
        }
    }
    const existing = lstatSafe(targetPath);
    if (existing) {
        if (existing.isSymbolicLink()) {
            throw new Error(`Refusing to overwrite symlink at "${normalizedPath}".`);
        }
        if (!existing.isFile()) {
            throw new Error(`Refusing to overwrite non-regular file at "${normalizedPath}".`);
        }
        if (existing.nlink > 1) {
            throw new Error(`Refusing to overwrite hard-linked file at "${normalizedPath}".`);
        }
    }
}

function ensureSafeParentDirectories(canonicalRoot: string, normalizedPath: string): void {
    const segments = normalizedPath.split('/');
    let currentPath = canonicalRoot;
    for (let i = 0; i < segments.length - 1; i++) {
        const partialRel = segments.slice(0, i + 1).join('/');
        currentPath = path.join(currentPath, segments[i]);
        const stat = lstatSafe(currentPath);
        if (!stat) {
            fs.mkdirSync(currentPath);
        } else if (stat.isSymbolicLink()) {
            throw new Error(`Refusing to traverse symlink directory "${partialRel}".`);
        } else if (!stat.isDirectory()) {
            throw new Error(`Refusing to write through non-directory "${partialRel}".`);
        }
        const realCurrent = fs.realpathSync(currentPath);
        if (!IsPathContained(canonicalRoot, realCurrent)) {
            throw new Error(`Refusing to write outside target directory via "${partialRel}".`);
        }
    }
}

function writeFileSafelyNoFollow(
    canonicalRoot: string,
    targetPath: string,
    relativePath: string,
    content: Uint8Array,
): void {
    const parentReal = fs.realpathSync(path.dirname(targetPath));
    if (parentReal !== canonicalRoot && !IsPathContained(canonicalRoot, parentReal)) {
        throw new Error(`Refusing to write outside target directory: "${relativePath}".`);
    }
    const existing = lstatSafe(targetPath);
    if (existing) {
        if (existing.isSymbolicLink()) {
            throw new Error(`Refusing to overwrite symlink at "${relativePath}".`);
        }
        if (!existing.isFile()) {
            throw new Error(`Refusing to overwrite non-regular file at "${relativePath}".`);
        }
        if (existing.nlink > 1) {
            throw new Error(`Refusing to overwrite hard-linked file at "${relativePath}".`);
        }
    }
    const noFollowFlag = fs.constants.O_NOFOLLOW ?? 0;
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag;
    let fd: number | null = null;
    try {
        fd = fs.openSync(targetPath, flags, EXPORT_FILE_MODE);
        fs.writeFileSync(fd, content);
    } finally {
        if (fd !== null) {
            fs.closeSync(fd);
        }
    }
}

function lstatSafe(filePath: string): fs.Stats | null {
    try {
        return fs.lstatSync(filePath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}
