import type { MJTestEntity_ITestConfiguration } from '@memberjunction/core-entities';
import { ResolveHarborSecurityLimits } from './limits.js';
import { NormalizeBundlePath, ReadDirectorySafely } from './path-safety.js';
import { DecodeTarGzSafely, DecodeTarSafely } from './tar-reader.js';
import {
    HARBOR_SCHEMA_VERSION,
    type HarborBundleFile,
    type HarborImportOptions,
    type HarborImportResult,
    type HarborSerializedBundleFile,
    type HarborSourceFormat,
    type HarborTaskManifest,
    type HarborToMJTestMapping,
    type HarborValidationIssue,
    type HarborValidationReport,
} from './types.js';
import { ValidateHarborBundleFiles } from './validator.js';

const MS_PER_SECOND = 1000; // Conversion factor from seconds to milliseconds

/**
 * Inertly imports a Harbor task bundle from an in-memory array of files
 * into a strongly typed `MJ: Tests` configuration mapping.
 */
export function ImportHarborBundleFromFiles(
    files: HarborBundleFile[],
    options?: HarborImportOptions,
): HarborImportResult {
    const validation = ValidateHarborBundleFiles(files, options);
    return finalizeImport('files', files, validation, options);
}

/**
 * Inertly imports a Harbor task bundle from a local directory without following symlinks,
 * rejecting special files and hardlinks, and enforcing all size/count/path limits.
 */
export function ImportHarborBundleFromDirectory(
    directoryPath: string,
    options?: HarborImportOptions,
): HarborImportResult {
    const limits = ResolveHarborSecurityLimits(options?.Limits);
    const readResult = ReadDirectorySafely(directoryPath, limits);
    if (readResult.Issues.some(issue => issue.Severity === 'error')) {
        return failedImport('directory', readResult.Issues);
    }
    const validation = ValidateHarborBundleFiles(readResult.Files, options);
    return finalizeImport('directory', readResult.Files, validation, options);
}

/**
 * Inertly imports a Harbor task bundle from an in-memory POSIX `.tar` archive buffer.
 */
export function ImportHarborBundleFromTar(
    tarBytes: Uint8Array,
    options?: HarborImportOptions,
): HarborImportResult {
    const limits = ResolveHarborSecurityLimits(options?.Limits);
    const decoded = DecodeTarSafely(tarBytes, limits);
    if (decoded.Issues.some(issue => issue.Severity === 'error')) {
        return failedImport('tar', decoded.Issues);
    }
    const validation = ValidateHarborBundleFiles(decoded.Files, options);
    return finalizeImport('tar', decoded.Files, validation, options);
}

/**
 * Inertly imports a Harbor task bundle from an in-memory `.tar.gz` archive buffer
 * with gzip-bomb protection enforced via `zlib.gunzipSync({ maxOutputLength })`.
 */
export function ImportHarborBundleFromTarGz(
    compressedBytes: Uint8Array,
    options?: HarborImportOptions,
): HarborImportResult {
    const limits = ResolveHarborSecurityLimits(options?.Limits);
    const decoded = DecodeTarGzSafely(compressedBytes, limits);
    if (decoded.Issues.some(issue => issue.Severity === 'error')) {
        return failedImport('tar.gz', decoded.Issues);
    }
    const validation = ValidateHarborBundleFiles(decoded.Files, options);
    return finalizeImport('tar.gz', decoded.Files, validation, options);
}

/**
 * Maps a validated Harbor manifest and bundle digest into the strongly typed
 * `MJ: Tests` configuration shape (`MJTestEntity_ITestConfiguration`).
 */
export function BuildMJTestMapping(
    manifest: HarborTaskManifest,
    taskDigestSha256: string,
    instructionMarkdown: string,
    validation: HarborValidationReport,
    bundleFiles?: HarborBundleFile[],
    options?: HarborImportOptions,
): HarborToMJTestMapping {
    const timeoutSec = manifest.Task.TimeoutSec;
    const pinnedImageDigest = validation.HasPinnedImage && manifest.Sandbox?.Image
        ? manifest.Sandbox.Image
        : undefined;
    const configuration: MJTestEntity_ITestConfiguration = {
        schemaVersion: HARBOR_SCHEMA_VERSION,
        harbor: {
            taskId: manifest.Task.Id,
            taskDigestSha256,
            ...(pinnedImageDigest ? { imageDigest: pinnedImageDigest } : {}),
            ...(timeoutSec !== undefined ? { timeoutSec } : {}),
        },
    };

    const tags = Array.from(new Set(['Harbor', ...(manifest.Task.Tags ?? [])]));
    const description = manifest.Task.Title
        ? `${manifest.Task.Title} (Harbor task ${manifest.Task.Id})`
        : `Imported Harbor benchmark task ${manifest.Task.Id}`;

    const serializedBundleFiles: HarborSerializedBundleFile[] | undefined = bundleFiles
        ? serializeCanonicalBundleFiles(bundleFiles, validation, options)
        : undefined;

    const inputDefinition = JSON.stringify(
        {
            harborTaskId: manifest.Task.Id,
            taskTitle: manifest.Task.Title ?? null,
            taskDigestSha256,
            instructionMarkdown,
            sandboxPolicy: manifest.Sandbox ?? null,
            verifier: manifest.Verifier ?? null,
            ...(serializedBundleFiles ? { bundleFiles: serializedBundleFiles } : {}),
        },
        null,
        2,
    );

    const expectedOutcomes = JSON.stringify(
        {
            source: 'HarborImport',
            rewardPath: manifest.Verifier?.RewardPath ?? 'logs/verifier/reward.json',
            parsedReward: validation.Reward,
        },
        null,
        2,
    );

    return {
        Name: manifest.Task.Title ? `Harbor: ${manifest.Task.Title}` : `Harbor: ${manifest.Task.Id}`,
        Description: description,
        InputDefinition: inputDefinition,
        ExpectedOutcomes: expectedOutcomes,
        Tags: JSON.stringify(tags),
        MaxExecutionTimeMS: timeoutSec !== undefined ? timeoutSec * MS_PER_SECOND : null,
        Configuration: configuration,
    };
}

function finalizeImport(
    sourceFormat: HarborSourceFormat,
    files: HarborBundleFile[],
    validation: HarborValidationReport,
    options?: HarborImportOptions,
): HarborImportResult {
    if (!validation.IsValid || !validation.Manifest || !validation.TaskDigestSha256) {
        return { SourceFormat: sourceFormat, Validation: validation, Mapping: null };
    }
    const instructionFile = files.find(f => f.Path === 'instruction.md');
    const instructionMarkdown = instructionFile
        ? Buffer.from(instructionFile.Content).toString('utf8')
        : '';
    const mapping = BuildMJTestMapping(
        validation.Manifest,
        validation.TaskDigestSha256,
        instructionMarkdown,
        validation,
        files,
        options,
    );
    return { SourceFormat: sourceFormat, Validation: validation, Mapping: mapping };
}

function serializeCanonicalBundleFiles(
    rawFiles: HarborBundleFile[],
    validation: HarborValidationReport,
    options?: HarborImportOptions,
): HarborSerializedBundleFile[] {
    const limits = ResolveHarborSecurityLimits(options?.Limits);
    const acceptedPaths = new Set(validation.Files.map(entry => entry.Path));
    const byPath = new Map<string, HarborBundleFile>();
    for (const file of rawFiles) {
        const normalized = NormalizeBundlePath(file.Path, limits);
        if (!normalized.Ok || !normalized.NormalizedPath) {
            continue;
        }
        const canonicalPath = normalized.NormalizedPath;
        if (acceptedPaths.has(canonicalPath) && !byPath.has(canonicalPath)) {
            byPath.set(canonicalPath, { Path: canonicalPath, Content: file.Content });
        }
    }
    return Array.from(byPath.values())
        .sort((a, b) => (a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0))
        .map(file => ({
            Path: file.Path,
            ContentBase64: Buffer.from(file.Content).toString('base64'),
        }));
}

function failedImport(
    sourceFormat: HarborSourceFormat,
    issues: HarborValidationIssue[],
): HarborImportResult {
    return {
        SourceFormat: sourceFormat,
        Validation: {
            IsValid: false,
            TaskDigestSha256: null,
            Manifest: null,
            HasPinnedImage: false,
            TotalBytes: 0,
            FileCount: 0,
            Issues: issues,
            Files: [],
            Reward: null,
        },
        Mapping: null,
    };
}
