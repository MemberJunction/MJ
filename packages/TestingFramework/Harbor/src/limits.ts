/**
 * Security limits for inert Harbor task bundle inspection, archive parsing,
 * TOML parsing, reward parsing, and filesystem import/export.
 *
 * All limits are caller-overridable via `Partial<HarborSecurityLimits>`.
 */
export interface HarborSecurityLimits {
    /** Maximum number of files allowed in a single Harbor task bundle. */
    MaxFiles: number;
    /** Maximum uncompressed byte length allowed for any single file. */
    MaxFileBytes: number;
    /** Maximum total uncompressed byte length across all files in a bundle. */
    MaxTotalBytes: number;
    /** Maximum directory nesting depth for any relative bundle path. */
    MaxPathDepth: number;
    /** Maximum character length for any relative bundle path. */
    MaxPathLength: number;
    /** Maximum uncompressed-to-compressed ratio allowed for archive entries. */
    MaxCompressionRatio: number;
    /** Maximum compressed byte length accepted for a `.tar.gz` bundle buffer. */
    MaxArchiveCompressedBytes: number;
    /** Maximum JSON nesting depth permitted when parsing `reward.json`. */
    MaxJsonDepth: number;
    /** Maximum byte length permitted for `reward.json` or `reward.txt`. */
    MaxRewardBytes: number;
    /** Maximum byte length permitted for `task.toml`. */
    MaxManifestBytes: number;
    /** Maximum nesting depth for dotted TOML table paths. */
    MaxTomlDepth: number;
    /** Maximum line count permitted when parsing `task.toml`. */
    MaxTomlLines: number;
    /** Maximum timeout value (seconds) allowed in `task.toml`. */
    MaxTimeoutSec: number;
    /** Minimum timeout value (seconds) allowed in `task.toml`. */
    MinTimeoutSec: number;
    /** Maximum UTF-8 preview character length generated per file for UI previewing. */
    MaxPreviewChars: number;
}

/** Default maximum files per Harbor task bundle to bound memory and validation work. */
export const DEFAULT_HARBOR_MAX_FILES = 256; // 256 files accommodates typical benchmark task bundles while blocking file-count bombs

/** Default maximum single file size (2 MiB) for inert bundle inspection. */
export const DEFAULT_HARBOR_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB per file cap for inert bundle inspection

/** Default maximum total uncompressed bundle size (16 MiB). */
export const DEFAULT_HARBOR_MAX_TOTAL_BYTES = 16 * 1024 * 1024; // 16 MiB uncompressed total bundle ceiling

/** Default maximum directory depth for relative paths inside a bundle. */
export const DEFAULT_HARBOR_MAX_PATH_DEPTH = 12; // 12 nested segments prevents path-depth exhaustion

/** Default maximum character length of a normalized relative path. */
export const DEFAULT_HARBOR_MAX_PATH_LENGTH = 240; // 240 chars stays safely below OS MAX_PATH limits across platforms

/** Default maximum archive compression ratio (uncompressed / compressed). */
export const DEFAULT_HARBOR_MAX_COMPRESSION_RATIO = 100; // 100:1 expansion ratio ceiling stops zip/gzip bombs

/** Default maximum compressed `.tar.gz` archive size (8 MiB). */
export const DEFAULT_HARBOR_MAX_ARCHIVE_COMPRESSED_BYTES = 8 * 1024 * 1024; // 8 MiB compressed input ceiling

/** Default maximum nesting depth accepted in `reward.json`. */
export const DEFAULT_HARBOR_MAX_JSON_DEPTH = 8; // 8 levels allows structured reward payloads while stopping stack exhaustion

/** Default maximum byte size for `reward.json` or `reward.txt` (256 KiB). */
export const DEFAULT_HARBOR_MAX_REWARD_BYTES = 256 * 1024; // 256 KiB cap for reward documents

/** Default maximum byte size for `task.toml` (64 KiB). */
export const DEFAULT_HARBOR_MAX_MANIFEST_BYTES = 64 * 1024; // 64 KiB cap for Harbor task manifest

/** Default maximum dotted table nesting depth in `task.toml`. */
export const DEFAULT_HARBOR_MAX_TOML_DEPTH = 6; // 6 levels exceeds Harbor schema depth while stopping abuse

/** Default maximum line count permitted in `task.toml`. */
export const DEFAULT_HARBOR_MAX_TOML_LINES = 2000; // 2000 lines prevents pathological TOML parsing latency

/** Default maximum execution timeout (seconds) accepted in `task.toml`. */
export const DEFAULT_HARBOR_MAX_TIMEOUT_SEC = 7200; // 2 hours upper bound for sandboxed benchmark tasks

/** Default minimum execution timeout (seconds) accepted in `task.toml`. */
export const DEFAULT_HARBOR_MIN_TIMEOUT_SEC = 1; // 1 second minimum positive timeout

/** Default UTF-8 preview excerpt length emitted per file for UI preview payloads. */
export const DEFAULT_HARBOR_MAX_PREVIEW_CHARS = 8192; // 8 KiB excerpt keeps preview payloads lightweight

/** Complete default security limit configuration. */
export const DEFAULT_HARBOR_SECURITY_LIMITS: Readonly<HarborSecurityLimits> = {
    MaxFiles: DEFAULT_HARBOR_MAX_FILES,
    MaxFileBytes: DEFAULT_HARBOR_MAX_FILE_BYTES,
    MaxTotalBytes: DEFAULT_HARBOR_MAX_TOTAL_BYTES,
    MaxPathDepth: DEFAULT_HARBOR_MAX_PATH_DEPTH,
    MaxPathLength: DEFAULT_HARBOR_MAX_PATH_LENGTH,
    MaxCompressionRatio: DEFAULT_HARBOR_MAX_COMPRESSION_RATIO,
    MaxArchiveCompressedBytes: DEFAULT_HARBOR_MAX_ARCHIVE_COMPRESSED_BYTES,
    MaxJsonDepth: DEFAULT_HARBOR_MAX_JSON_DEPTH,
    MaxRewardBytes: DEFAULT_HARBOR_MAX_REWARD_BYTES,
    MaxManifestBytes: DEFAULT_HARBOR_MAX_MANIFEST_BYTES,
    MaxTomlDepth: DEFAULT_HARBOR_MAX_TOML_DEPTH,
    MaxTomlLines: DEFAULT_HARBOR_MAX_TOML_LINES,
    MaxTimeoutSec: DEFAULT_HARBOR_MAX_TIMEOUT_SEC,
    MinTimeoutSec: DEFAULT_HARBOR_MIN_TIMEOUT_SEC,
    MaxPreviewChars: DEFAULT_HARBOR_MAX_PREVIEW_CHARS,
};

/**
 * Merges caller-supplied limit overrides onto {@link DEFAULT_HARBOR_SECURITY_LIMITS}
 * and validates that every numeric limit is a positive finite integer.
 */
export function ResolveHarborSecurityLimits(
    overrides?: Partial<HarborSecurityLimits>,
): HarborSecurityLimits {
    const merged: HarborSecurityLimits = {
        ...DEFAULT_HARBOR_SECURITY_LIMITS,
        ...(overrides ?? {}),
    };
    const keys = Object.keys(merged) as Array<keyof HarborSecurityLimits>;
    for (const key of keys) {
        const value = merged[key];
        if (!Number.isFinite(value) || value <= 0) {
            throw new Error(`Invalid Harbor security limit "${key}": must be a positive finite number.`);
        }
    }
    if (merged.MinTimeoutSec > merged.MaxTimeoutSec) {
        throw new Error('Invalid Harbor security limits: MinTimeoutSec cannot exceed MaxTimeoutSec.');
    }
    if (merged.MaxFileBytes > merged.MaxTotalBytes) {
        throw new Error('Invalid Harbor security limits: MaxFileBytes cannot exceed MaxTotalBytes.');
    }
    return merged;
}
