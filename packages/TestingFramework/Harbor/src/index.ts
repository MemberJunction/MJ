/**
 * @memberjunction/testing-harbor
 *
 * Inert Harbor task bundle validator, importer, exporter, deterministic SHA-256
 * digest calculator, path/symlink/archive-bomb defense suite, and safe reward parser.
 *
 * Contract C Slice C/S-1 strictly prohibits untrusted code execution, shell
 * spawning, and container execution.
 */

export * from './limits.js';
export * from './types.js';
export { ComputeBytesSha256, ComputeTaskDigestSha256 } from './digest.js';
export {
    IsHarborHostArtifactPath,
    IsPathContained,
    NormalizeBundlePath,
    ReadDirectorySafely,
    SanitizeBundleFiles,
    ValidateArchiveEntries,
    type NormalizedPathResult,
} from './path-safety.js';
export {
    ParseTomlSafe,
    SerializeTomlSafe,
    type TomlParseResult,
    type TomlScalar,
    type TomlTable,
    type TomlValue,
} from './toml-parser.js';
export { ParseHarborReward, type RewardParseOutcome } from './reward-parser.js';
export { DecodeTarGzSafely, DecodeTarSafely, type TarDecodeResult } from './tar-reader.js';
export { ClassifyHarborFileRole, ValidateHarborBundleFiles } from './validator.js';
export {
    BuildMJTestMapping,
    ImportHarborBundleFromDirectory,
    ImportHarborBundleFromFiles,
    ImportHarborBundleFromTar,
    ImportHarborBundleFromTarGz,
} from './importer.js';
export { ExportHarborBundle, WriteHarborBundleToDirectory } from './exporter.js';
