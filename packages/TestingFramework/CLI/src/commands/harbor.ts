/**
 * @fileoverview Inert Harbor task bundle CLI command implementation (Contract C Slice C/S-1).
 * @module @memberjunction/testing-cli
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    DEFAULT_HARBOR_MAX_ARCHIVE_COMPRESSED_BYTES,
    DEFAULT_HARBOR_MAX_REWARD_BYTES,
    ExportHarborBundle,
    ImportHarborBundleFromDirectory,
    ImportHarborBundleFromTar,
    ImportHarborBundleFromTarGz,
    ParseHarborReward,
    WriteHarborBundleToDirectory,
    type HarborExportInput,
    type HarborImportOptions,
    type HarborImportResult,
    type HarborNetworkPolicy,
    type HarborTaskBundle,
    type HarborVerifierSection,
    type RewardParseOutcome,
} from '@memberjunction/testing-harbor';
import type { MJTestEntity_ITestConfiguration } from '@memberjunction/core-entities';

/** Options for `HarborCommand.Validate` and `HarborCommand.Import`. */
export interface HarborCliInspectOptions {
    /** Treat unpinned container images (missing `@sha256:`) as errors. */
    RequirePinnedImage?: boolean;
    /** Treat `network_policy` values other than `'none'` as errors. */
    RequireAirGappedNetwork?: boolean;
    /** Include truncated UTF-8 text previews in file summaries. */
    IncludePreviews?: boolean;
    /** Optional pass threshold when parsing numeric-only `reward.txt`. */
    RewardPassThreshold?: number;
    /** Optional JSON file destination for writing the `MJ: Tests` import mapping. */
    OutputPath?: string;
}

/** Options for `HarborCommand.Export`. */
export interface HarborCliExportOptions {
    /** Override sandbox network policy written to `task.toml` (defaults to `'none'`). */
    NetworkPolicy?: HarborNetworkPolicy;
}

/** Options for `HarborCommand.ParseReward`. */
export interface HarborCliRewardOptions {
    /** Pass threshold used when `passed` is omitted in reward input. */
    PassThreshold?: number;
}

/**
 * Inert Harbor interop command wrapper — zero database access required,
 * zero shell spawning, zero container execution, zero untrusted code execution.
 */
export class HarborCommand {
    /**
     * Validates a Harbor task bundle from a local directory, `.tar`, or `.tar.gz` archive.
     */
    public Validate(targetPath: string, options: HarborCliInspectOptions = {}): HarborImportResult {
        return this.loadBundle(targetPath, toImportOptions(options));
    }

    /**
     * Imports a Harbor task bundle into an inert `MJ: Tests` mapping JSON object
     * and optionally writes the mapping to `options.OutputPath`.
     */
    public Import(targetPath: string, options: HarborCliInspectOptions = {}): HarborImportResult {
        const result = this.loadBundle(targetPath, toImportOptions(options));
        if (options.OutputPath && result.Validation.IsValid && result.Mapping) {
            const resolved = path.resolve(options.OutputPath);
            fs.mkdirSync(path.dirname(resolved), { recursive: true });
            fs.writeFileSync(resolved, `${JSON.stringify(result.Mapping, null, 2)}\n`, 'utf8');
        }
        return result;
    }

    /**
     * Exports a Harbor bundle from an input JSON file describing an `MJ: Tests`
     * configuration mapping and writes it safely to a new or empty `outputDirectory`.
     *
     * Note: Exporting from a mapping JSON does not carry the original bundle's files
     * (such as verifier scripts or environment assets). Check `bundle.Warnings` for
     * missing verifier entrypoints or digest mismatches against the source mapping.
     */
    public Export(
        inputJsonPath: string,
        outputDirectory: string,
        options: HarborCliExportOptions = {},
    ): HarborTaskBundle {
        const raw = fs.readFileSync(path.resolve(inputJsonPath), 'utf8');
        const parsed = parseExportInput(raw, options.NetworkPolicy);
        const bundle = ExportHarborBundle(parsed);
        WriteHarborBundleToDirectory(bundle, path.resolve(outputDirectory));
        return bundle;
    }

    /**
     * Safely parses a Harbor `reward.json` or `reward.txt` file with strict size limits.
     */
    public ParseReward(filePath: string, options: HarborCliRewardOptions = {}): RewardParseOutcome {
        const resolved = path.resolve(filePath);
        const readResult = readRegularFileWithLimit(resolved, DEFAULT_HARBOR_MAX_REWARD_BYTES);
        if (!readResult.Ok) {
            if (readResult.Reason === 'not_regular') {
                return { Ok: false, Error: 'Reward path must be a regular non-symlink file.' };
            }
            return {
                Ok: false,
                Error: `Reward file (${readResult.SizeBytes} bytes) exceeds maximum of ${DEFAULT_HARBOR_MAX_REWARD_BYTES} bytes.`,
            };
        }
        const content = readResult.Data.toString('utf8');
        return ParseHarborReward(content, path.basename(resolved), {
            PassThreshold: options.PassThreshold,
        });
    }

    /**
     * Formats a concise human-readable summary of a validation/import result.
     * Escapes control characters in untrusted bundle strings before printing.
     */
    public FormatReport(result: HarborImportResult): string {
        const v = result.Validation;
        const taskId = v.Manifest?.Task.Id ? sanitizeTerminalText(v.Manifest.Task.Id) : '(none)';
        const digest = v.TaskDigestSha256 ? sanitizeTerminalText(v.TaskDigestSha256) : '(unavailable)';
        const lines: string[] = [
            `Harbor Bundle Validation (${sanitizeTerminalText(result.SourceFormat)}): ${v.IsValid ? 'VALID' : 'INVALID'}`,
            `  Task ID:       ${taskId}`,
            `  Digest:        ${digest}`,
            `  Files:         ${v.FileCount} (${v.TotalBytes} bytes)`,
            `  Pinned Image:  ${v.HasPinnedImage ? 'yes' : 'no'}`,
        ];
        if (v.Reward) {
            lines.push(`  Reward:        ${v.Reward.Aggregate} (${v.Reward.Passed ? 'PASSED' : 'FAILED'}, ${v.Reward.Format})`);
        }
        for (const issue of v.Issues) {
            const loc = issue.Path ? ` [${sanitizeTerminalText(issue.Path)}]` : '';
            const code = sanitizeTerminalText(issue.Code);
            const message = sanitizeTerminalText(issue.Message);
            lines.push(`  ${issue.Severity.toUpperCase()} ${code}${loc}: ${message}`);
        }
        return lines.join('\n');
    }

    private loadBundle(targetPath: string, options: HarborImportOptions): HarborImportResult {
        const resolved = path.resolve(targetPath);
        const lower = resolved.toLowerCase();
        if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
            const bytes = readArchiveFileSafely(resolved);
            return ImportHarborBundleFromTarGz(bytes, options);
        }
        if (lower.endsWith('.tar')) {
            const bytes = readArchiveFileSafely(resolved);
            return ImportHarborBundleFromTar(bytes, options);
        }
        return ImportHarborBundleFromDirectory(resolved, options);
    }
}

/**
 * Escapes C0 (0x00–0x1F), DEL (0x7F), and C1 (0x80–0x9F) control characters as `\xNN`
 * so untrusted bundle text cannot inject ANSI escape sequences into terminal output.
 */
function sanitizeTerminalText(value: string): string {
    let output = '';
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
            output += `\\x${code.toString(16).padStart(2, '0')}`;
        } else {
            output += value[i];
        }
    }
    return output;
}

function toImportOptions(options: HarborCliInspectOptions): HarborImportOptions {
    return {
        RequirePinnedImage: options.RequirePinnedImage,
        RequireAirGappedNetwork: options.RequireAirGappedNetwork,
        IncludePreviews: options.IncludePreviews,
        RewardPassThreshold: options.RewardPassThreshold,
    };
}

type SafeFileReadResult =
    | { Ok: true; Data: Buffer }
    | { Ok: false; Reason: 'not_regular' }
    | { Ok: false; Reason: 'too_large'; SizeBytes: number };

const READ_CHUNK_SIZE_BYTES = 64 * 1024; // 64 KiB streaming chunk bounds allocation while enforcing size limits

function isErrnoCode(error: unknown, code: string): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && (error as NodeJS.ErrnoException).code === code;
}

function readRegularFileWithLimit(resolvedPath: string, maxBytes: number): SafeFileReadResult {
    const flags =
        fs.constants.O_RDONLY |
        (fs.constants.O_NOFOLLOW ?? 0) |
        (fs.constants.O_NONBLOCK ?? 0);
    let fd: number;
    try {
        fd = fs.openSync(resolvedPath, flags);
    } catch (error) {
        if (isErrnoCode(error, 'ELOOP')) {
            return { Ok: false, Reason: 'not_regular' };
        }
        throw error;
    }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) {
            return { Ok: false, Reason: 'not_regular' };
        }
        if (stat.size > maxBytes) {
            return { Ok: false, Reason: 'too_large', SizeBytes: stat.size };
        }
        return readBoundedFromFd(fd, stat.size, maxBytes);
    } finally {
        fs.closeSync(fd);
    }
}

function readBoundedFromFd(fd: number, initialSize: number, maxBytes: number): SafeFileReadResult {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (true) {
        const remaining = maxBytes - totalBytes;
        const suggested = initialSize > totalBytes ? initialSize - totalBytes + 1 : READ_CHUNK_SIZE_BYTES;
        const allocSize = Math.min(Math.max(suggested, 1), READ_CHUNK_SIZE_BYTES, remaining + 1);
        const chunk = Buffer.allocUnsafe(allocSize);
        const bytesRead = fs.readSync(fd, chunk, 0, allocSize, null);
        if (bytesRead === 0) {
            break;
        }
        totalBytes += bytesRead;
        if (totalBytes > maxBytes) {
            return { Ok: false, Reason: 'too_large', SizeBytes: totalBytes };
        }
        chunks.push(bytesRead === allocSize ? chunk : chunk.subarray(0, bytesRead));
    }
    return { Ok: true, Data: Buffer.concat(chunks, totalBytes) };
}

function readArchiveFileSafely(resolvedPath: string): Uint8Array {
    const readResult = readRegularFileWithLimit(resolvedPath, DEFAULT_HARBOR_MAX_ARCHIVE_COMPRESSED_BYTES);
    if (!readResult.Ok) {
        if (readResult.Reason === 'not_regular') {
            throw new Error('Archive path must be a regular non-symlink file.');
        }
        throw new Error(
            `Archive size (${readResult.SizeBytes} bytes) exceeds maximum of ${DEFAULT_HARBOR_MAX_ARCHIVE_COMPRESSED_BYTES} bytes.`,
        );
    }
    return new Uint8Array(readResult.Data);
}

function parseExportInput(raw: string, networkPolicyOverride?: HarborNetworkPolicy): HarborExportInput {
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Export input JSON must be an object.');
    }
    const name = typeof data.Name === 'string' && data.Name.trim().length > 0
        ? data.Name.trim()
        : '';
    if (!name) {
        throw new Error('Export input JSON requires a non-empty "Name" string.');
    }
    const config = data.Configuration as MJTestEntity_ITestConfiguration | undefined;
    if (!config || typeof config !== 'object' || !config.harbor?.taskId) {
        throw new Error('Export input JSON requires "Configuration.harbor.taskId".');
    }
    const inputDef = parseInputDefinitionRecord(data.InputDefinition);
    const instructionMarkdown = extractInstructionMarkdown(data, inputDef);
    const networkPolicy = networkPolicyOverride ?? extractNetworkPolicy(inputDef);
    const verifier = extractVerifier(data, inputDef);
    const explicitTitle = extractTaskTitle(data, inputDef);
    const tags = Array.isArray(data.Tags)
        ? data.Tags.filter((tag): tag is string => typeof tag === 'string')
        : typeof data.Tags === 'string'
            ? parseStringTags(data.Tags)
            : undefined;

    return {
        Configuration: config,
        Name: name,
        ...(explicitTitle !== undefined ? { Title: explicitTitle } : {}),
        Description: typeof data.Description === 'string' ? data.Description : undefined,
        InstructionMarkdown: instructionMarkdown,
        Version: typeof data.Version === 'string' ? data.Version : undefined,
        Difficulty: typeof data.Difficulty === 'string' ? data.Difficulty : undefined,
        Category: typeof data.Category === 'string' ? data.Category : undefined,
        Tags: tags,
        ...(verifier !== undefined ? { Verifier: verifier } : {}),
        VerifierScript: typeof data.VerifierScript === 'string' ? data.VerifierScript : undefined,
        NetworkPolicy: networkPolicy,
        MaxExecutionTimeMS: typeof data.MaxExecutionTimeMS === 'number' ? data.MaxExecutionTimeMS : null,
    };
}

function extractTaskTitle(
    data: Record<string, unknown>,
    inputDef: Record<string, unknown> | null,
): string | undefined {
    if (typeof data.Title === 'string') {
        return data.Title;
    }
    if (inputDef && Object.prototype.hasOwnProperty.call(inputDef, 'taskTitle')) {
        return typeof inputDef.taskTitle === 'string' ? inputDef.taskTitle : '';
    }
    return undefined;
}

function extractVerifier(
    data: Record<string, unknown>,
    inputDef: Record<string, unknown> | null,
): HarborVerifierSection | undefined {
    const raw = (data.Verifier && typeof data.Verifier === 'object' && !Array.isArray(data.Verifier))
        ? data.Verifier as Record<string, unknown>
        : (inputDef?.verifier && typeof inputDef.verifier === 'object' && !Array.isArray(inputDef.verifier))
            ? inputDef.verifier as Record<string, unknown>
            : null;
    if (!raw) {
        return undefined;
    }
    const entrypoint = typeof raw.Entrypoint === 'string'
        ? raw.Entrypoint
        : typeof raw.entrypoint === 'string'
            ? raw.entrypoint
            : undefined;
    const timeoutSec = typeof raw.TimeoutSec === 'number' && Number.isFinite(raw.TimeoutSec)
        ? raw.TimeoutSec
        : typeof raw.timeout_sec === 'number' && Number.isFinite(raw.timeout_sec)
            ? raw.timeout_sec
            : undefined;
    const rewardPath = typeof raw.RewardPath === 'string'
        ? raw.RewardPath
        : typeof raw.reward_path === 'string'
            ? raw.reward_path
            : undefined;
    if (entrypoint === undefined && timeoutSec === undefined && rewardPath === undefined) {
        return undefined;
    }
    return {
        ...(entrypoint !== undefined ? { Entrypoint: entrypoint } : {}),
        ...(timeoutSec !== undefined ? { TimeoutSec: timeoutSec } : {}),
        ...(rewardPath !== undefined ? { RewardPath: rewardPath } : {}),
    };
}

function parseInputDefinitionRecord(raw: unknown): Record<string, unknown> | null {
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw) as unknown;
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? parsed as Record<string, unknown>
                : null;
        } catch {
            return null;
        }
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return raw as Record<string, unknown>;
    }
    return null;
}

function extractInstructionMarkdown(
    data: Record<string, unknown>,
    inputDef: Record<string, unknown> | null,
): string | undefined {
    if (typeof data.InstructionMarkdown === 'string' && data.InstructionMarkdown.trim().length > 0) {
        return data.InstructionMarkdown;
    }
    if (inputDef && typeof inputDef.instructionMarkdown === 'string' && inputDef.instructionMarkdown.trim().length > 0) {
        return inputDef.instructionMarkdown;
    }
    return undefined;
}

function extractNetworkPolicy(inputDef: Record<string, unknown> | null): HarborNetworkPolicy | undefined {
    const sandbox = inputDef?.sandboxPolicy;
    if (!sandbox || typeof sandbox !== 'object' || Array.isArray(sandbox)) {
        return undefined;
    }
    const candidate = (sandbox as Record<string, unknown>).NetworkPolicy;
    if (candidate === 'none' || candidate === 'restricted' || candidate === 'allow') {
        return candidate;
    }
    return undefined;
}

function parseStringTags(tagsJson: string): string[] | undefined {
    try {
        const parsed = JSON.parse(tagsJson) as unknown;
        return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === 'string')
            : undefined;
    } catch {
        return undefined;
    }
}
