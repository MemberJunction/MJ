import type { MJTestEntity_ITestConfiguration } from '@memberjunction/core-entities';
import type { HarborSecurityLimits } from './limits.js';

/** Schema version emitted for C/S-1 Harbor task interop mappings. */
export const HARBOR_SCHEMA_VERSION = 1; // v1 initial locked Contract C/S-1 schema version

/** Supported Harbor task source formats for inert inspection. */
export type HarborSourceFormat = 'directory' | 'files' | 'tar' | 'tar.gz' | 'export';

/** Allowed network policies declared in a Harbor task manifest. */
export type HarborNetworkPolicy = 'none' | 'restricted' | 'allow';

/** Severity level for bundle validation issues. */
export type HarborValidationSeverity = 'error' | 'warning';

/** Logical file role within a Harbor task bundle. */
export type HarborFileRole =
    | 'manifest'
    | 'instruction'
    | 'verifier'
    | 'reward'
    | 'solution'
    | 'environment'
    | 'other';

/** Archive entry type observed when validating tar/zip metadata. */
export type HarborArchiveEntryType =
    | 'file'
    | 'directory'
    | 'symlink'
    | 'hardlink'
    | 'char_device'
    | 'block_device'
    | 'fifo'
    | 'other';

/** A single in-memory file belonging to a Harbor task bundle. */
export interface HarborBundleFile {
    /** Relative POSIX path inside the bundle root (e.g. `task.toml`, `tests/test.sh`). */
    Path: string;
    /** Raw file content bytes. */
    Content: Uint8Array;
}

/** JSON-serializable bundle file entry persisted in `MJ: Tests.InputDefinition`. */
export interface HarborSerializedBundleFile {
    /** Canonical relative POSIX path inside the bundle root. */
    Path: string;
    /** Base64-encoded raw file content bytes for exact digest verification. */
    ContentBase64: string;
}

/** Archive entry metadata checked before/during extraction. */
export interface HarborArchiveEntryMetadata {
    /** Raw archive entry path prior to normalization. */
    Path: string;
    /** Archive entry kind. */
    EntryType: HarborArchiveEntryType;
    /** Uncompressed byte size declared or measured for this entry. */
    UncompressedBytes: number;
    /** Optional compressed byte size for compression-ratio bomb checks. */
    CompressedBytes?: number;
    /** Optional declared byte size (when verifying header vs extracted payload). */
    DeclaredBytes?: number;
}

/** Structured validation error or warning produced during inert bundle checks. */
export interface HarborValidationIssue {
    /** Severity: `'error'` blocks import; `'warning'` permits import with review. */
    Severity: HarborValidationSeverity;
    /** Stable machine-readable issue code. */
    Code: string;
    /** Human-readable explanation. */
    Message: string;
    /** Optional relative bundle path associated with this issue. */
    Path?: string;
}

/** Parsed `[task]` section from `task.toml`. */
export interface HarborTaskSection {
    /** Stable Harbor task identifier. */
    Id: string;
    /** Optional display title. */
    Title?: string;
    /** Optional semantic version string. */
    Version?: string;
    /** Optional difficulty label. */
    Difficulty?: string;
    /** Optional category label. */
    Category?: string;
    /** Execution timeout in seconds. */
    TimeoutSec?: number;
    /** Optional tags declared on the task. */
    Tags?: string[];
}

/** Parsed `[sandbox]` section from `task.toml`. */
export interface HarborSandboxSection {
    /** Preferred sandbox provider name (Contract C/S-2 requires `Substrate`). */
    Provider?: string;
    /** Container image reference (should be pinned with `@sha256:...`). */
    Image?: string;
    /** Network isolation policy (`'none'` recommended/expected for Contract C). */
    NetworkPolicy?: HarborNetworkPolicy;
    /** Whether verifier runs in a separate clean sandbox container. */
    SeparateVerifier?: boolean;
    /** Whether local host fallback execution is permitted (must be `false`). */
    AllowLocalFallback?: boolean;
    /** Optional memory limit in megabytes. */
    MemoryMb?: number;
    /** Optional CPU count limit. */
    CpuCount?: number;
}

/** Parsed `[verifier]` section from `task.toml`. */
export interface HarborVerifierSection {
    /** Relative path to verifier entrypoint inside the bundle (metadata only in C/S-1). */
    Entrypoint?: string;
    /** Verifier timeout in seconds. */
    TimeoutSec?: number;
    /** Relative reward output path expected from verifier execution. */
    RewardPath?: string;
}

/** Strongly typed representation of a Harbor `task.toml` manifest. */
export interface HarborTaskManifest {
    /** `[task]` metadata section. */
    Task: HarborTaskSection;
    /** Optional `[sandbox]` configuration section. */
    Sandbox?: HarborSandboxSection;
    /** Optional `[verifier]` metadata section. */
    Verifier?: HarborVerifierSection;
    /** Optional `[metadata]` flat string/number/boolean key-value pairs. */
    Metadata?: Record<string, string | number | boolean>;
}

/** Safely parsed Harbor reward result from `reward.json` or `reward.txt`. */
export interface HarborRewardResult {
    /** Format of the reward artifact that was parsed. */
    Format: 'reward.json' | 'reward.txt';
    /** Normalized finite aggregate score. */
    Aggregate: number;
    /** Whether the reward indicates a passing run (explicit or derived via threshold). */
    Passed: boolean;
    /** Optional per-check or per-criterion numeric subscores. */
    Subscores: Record<string, number>;
    /** Optional task ID echoed inside `reward.json`. */
    TaskId?: string;
    /** Optional sandbox provider echoed inside `reward.json`. */
    SandboxProvider?: string;
    /** Optional network policy echoed inside `reward.json`. */
    NetworkPolicy?: string;
    /** Non-fatal warnings encountered while parsing reward data. */
    Warnings: string[];
}

/** Metadata summary for a single validated file in a Harbor bundle. */
export interface HarborBundleFileSummary {
    /** Canonical POSIX relative path. */
    Path: string;
    /** Detected logical role. */
    Role: HarborFileRole;
    /** Exact file size in bytes. */
    ByteSize: number;
    /** Lowercase SHA-256 hex digest of the raw file bytes (`sha256:<hex>`). */
    Sha256: string;
    /** Optional truncated UTF-8 text preview for display in inert UI widgets. */
    TextPreview?: string;
    /** Whether `TextPreview` was truncated due to `MaxPreviewChars`. */
    IsTruncated: boolean;
}

/** Complete validation report for a Harbor task bundle. */
export interface HarborValidationReport {
    /** True when zero `Severity: 'error'` issues were recorded. */
    IsValid: boolean;
    /** Deterministic SHA-256 bundle digest (`sha256:<hex>`), when files passed safety checks. */
    TaskDigestSha256: string | null;
    /** Parsed manifest if `task.toml` existed and parsed successfully. */
    Manifest: HarborTaskManifest | null;
    /** True when `Sandbox.Image` is pinned with an explicit `@sha256:<64-hex>` digest. */
    HasPinnedImage: boolean;
    /** Total uncompressed size across accepted bundle files. */
    TotalBytes: number;
    /** Count of accepted bundle files. */
    FileCount: number;
    /** Structured errors and warnings. */
    Issues: HarborValidationIssue[];
    /** Per-file metadata summaries. */
    Files: HarborBundleFileSummary[];
    /** Optional parsed reward summary if a reward artifact was present in the bundle. */
    Reward: HarborRewardResult | null;
}

/** Target mapping from a Harbor bundle to `MJ: Tests` record fields + `Configuration`. */
export interface HarborToMJTestMapping {
    /** Suggested `MJ: Tests.Name` value. */
    Name: string;
    /** Suggested `MJ: Tests.Description` value. */
    Description: string;
    /** Suggested `MJ: Tests.InputDefinition` JSON string. */
    InputDefinition: string;
    /** Suggested `MJ: Tests.ExpectedOutcomes` JSON string. */
    ExpectedOutcomes: string;
    /** Suggested `MJ: Tests.Tags` JSON string. */
    Tags: string;
    /** Suggested `MJ: Tests.MaxExecutionTimeMS` value. */
    MaxExecutionTimeMS: number | null;
    /** Strongly typed `MJ: Tests.Configuration` object (`MJTestEntity_ITestConfiguration`). */
    Configuration: MJTestEntity_ITestConfiguration;
}

/** Result of importing a Harbor bundle into an inert `MJ: Tests` mapping. */
export interface HarborImportResult {
    /** Source format the bundle was imported from. */
    SourceFormat: HarborSourceFormat;
    /** Full validation report. */
    Validation: HarborValidationReport;
    /** Populated target mapping when `Validation.IsValid` is `true`, otherwise `null`. */
    Mapping: HarborToMJTestMapping | null;
}

/** Input required to export an `MJ: Tests` record (or mapping) as a Harbor task bundle. */
export interface HarborExportInput {
    /** Strongly typed `MJ: Tests.Configuration` object containing `.harbor`. */
    Configuration: MJTestEntity_ITestConfiguration;
    /** Test name (used as default task title in `task.toml` and `instruction.md`). */
    Name: string;
    /** Optional explicit `task.toml` `[task].title` override (takes precedence over `Name`). */
    Title?: string;
    /** Optional test description / prompt instruction fallback. */
    Description?: string;
    /** Optional explicit Markdown content for `instruction.md`. */
    InstructionMarkdown?: string;
    /** Optional `task.toml` version override (defaults to `'1.0.0'`). */
    Version?: string;
    /** Optional difficulty label. */
    Difficulty?: string;
    /** Optional category label. */
    Category?: string;
    /** Optional tags array. */
    Tags?: string[];
    /** Optional verifier section metadata preserved in `task.toml` `[verifier]`. */
    Verifier?: HarborVerifierSection;
    /** Optional verifier script text emitted to `Verifier.Entrypoint` or `tests/test.sh` (never executed by C/S-1). */
    VerifierScript?: string;
    /** Optional extra bundle files (validated for path safety and limits). */
    AdditionalFiles?: HarborBundleFile[];
    /** Optional reward summary serialized as `reward.json`. */
    Reward?: HarborRewardResult;
    /** Optional sandbox network policy (defaults to `'none'`). */
    NetworkPolicy?: HarborNetworkPolicy;
    /** Optional `MaxExecutionTimeMS` fallback if `Configuration.harbor.timeoutSec` is omitted. */
    MaxExecutionTimeMS?: number | null;
}

/** Deterministic exported Harbor task bundle. */
export interface HarborTaskBundle {
    /** Parsed manifest written into `task.toml`. */
    Manifest: HarborTaskManifest;
    /** Deterministic SHA-256 digest of all bundle files (`sha256:<hex>`). */
    TaskDigestSha256: string;
    /** Canonically sorted bundle files. */
    Files: HarborBundleFile[];
    /** Total uncompressed size across all bundle files. */
    TotalBytes: number;
    /** Non-fatal warnings emitted when the exported bundle is incomplete or its digest differs from the source mapping. */
    Warnings: HarborValidationIssue[];
}

/** Options accepted by Harbor validation and import functions. */
export interface HarborImportOptions {
    /** Optional overrides for default security limits. */
    Limits?: Partial<HarborSecurityLimits>;
    /** When true, missing `@sha256:` image digest is treated as an error rather than a warning. */
    RequirePinnedImage?: boolean;
    /** When true, `network_policy` other than `'none'` emits an error rather than a warning. */
    RequireAirGappedNetwork?: boolean;
    /** When true, include truncated UTF-8 text previews in `Validation.Files`. */
    IncludePreviews?: boolean;
    /** Pass threshold used when deriving `Passed` from numeric-only `reward.txt` (default `1`). */
    RewardPassThreshold?: number;
}
