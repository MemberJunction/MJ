import * as fs from 'node:fs';
import * as path from 'node:path';
import { ComputeTaskDigestSha256 } from './digest.js';
import { ResolveHarborSecurityLimits, type HarborSecurityLimits } from './limits.js';
import { IsPathContained, NormalizeBundlePath, SanitizeBundleFiles } from './path-safety.js';
import { SerializeTomlSafe, type TomlTable } from './toml-parser.js';
import type { HarborBundleFile, HarborExportInput, HarborTaskBundle, HarborTaskManifest } from './types.js';

const MS_PER_SECOND = 1000; // Conversion factor from milliseconds to seconds
const DEFAULT_EXPORT_VERSION = '1.0.0'; // Default Harbor manifest version emitted when unset

/**
 * Exports an `MJ: Tests` configuration mapping back into a deterministic,
 * canonically sorted, inert Harbor task bundle with computed `taskDigestSha256`.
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
            Title: input.Name,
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
        Verifier: input.VerifierScript
            ? { Entrypoint: 'tests/test.sh', RewardPath: 'logs/verifier/reward.json' }
            : undefined,
    };

    const rawFiles = assembleExportFiles(input, manifest);
    const sanitized = SanitizeBundleFiles(rawFiles, limits);
    const errors = sanitized.Issues.filter(i => i.Severity === 'error');
    if (errors.length > 0) {
        throw new Error(`Exported Harbor bundle failed validation: ${errors[0].Message}`);
    }

    return {
        Manifest: manifest,
        TaskDigestSha256: ComputeTaskDigestSha256(sanitized.Files),
        Files: sanitized.Files,
        TotalBytes: sanitized.TotalBytes,
    };
}

/**
 * Safely writes an exported {@link HarborTaskBundle} to a target directory,
 * refusing symlink targets, path escapes, and files exceeding security limits.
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

    for (const file of sanitized.Files) {
        const norm = NormalizeBundlePath(file.Path, limits);
        if (!norm.Ok || !norm.NormalizedPath) {
            throw new Error(norm.Issue?.Message ?? `Invalid bundle path "${file.Path}".`);
        }
        const targetPath = path.join(canonicalRoot, norm.NormalizedPath);
        if (!IsPathContained(canonicalRoot, targetPath)) {
            throw new Error(`Refusing to write outside target directory: "${norm.NormalizedPath}".`);
        }
        const parentDir = path.dirname(targetPath);
        fs.mkdirSync(parentDir, { recursive: true });
        assertNoSymlinkAtPath(targetPath, norm.NormalizedPath);
        fs.writeFileSync(targetPath, file.Content);
    }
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
            Path: 'tests/test.sh',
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
    if (fs.existsSync(outputDirectory)) {
        const stat = fs.lstatSync(outputDirectory);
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

function assertNoSymlinkAtPath(targetPath: string, relativePath: string): void {
    if (!fs.existsSync(targetPath)) {
        return;
    }
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlink at "${relativePath}".`);
    }
}
