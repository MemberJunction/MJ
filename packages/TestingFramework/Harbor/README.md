# @memberjunction/testing-harbor

Inert MemberJunction **Harbor** task bundle validator, importer, exporter, deterministic SHA-256 digest calculator, path/symlink/archive-bomb defense suite, safe TOML parser, and safe reward parser (**Contract C/S-1**).

> [!IMPORTANT]
> **Zero Execution Guarantee:** `@memberjunction/testing-harbor` is strictly inert — it performs **zero** untrusted code execution, shell spawning, or container execution. Sandboxed execution of imported Harbor tasks is handled separately by `HarborTaskDriver` + `SubstrateSandboxProvider` in [`@memberjunction/testing-engine`](../Engine/README.md) (Contract C/S-2).

> **Related Docs:** [Testing Framework Root](../README.md) · [Plugin Architecture & Harbor Sandbox Guide](../../../guides/testing-framework/plugin-architecture-and-custom-drivers.md) · [Workbench & UI Tour (Harbor Import / Export)](../../../guides/testing-framework/workbench-and-ui.md) · [CLI (`mj harbor`)](../CLI/README.md)

---

## Architecture

```mermaid
flowchart LR
    IN["Harbor Bundle (Directory / .tar / .tar.gz / Files)"]
    SAFE["Path, Symlink & Archive-Bomb Defense (DecodeTar*, ReadDirectorySafely, SanitizeBundleFiles)"]
    TOML["Safe TOML Parser (ParseTomlSafe)"]
    VAL["Validator & File Role Classifier (ValidateHarborBundleFiles)"]
    DIG["Deterministic SHA-256 Digest (ComputeTaskDigestSha256)"]
    MAP["MJ: Tests Mapper (BuildMJTestMapping)"]
    REW["Safe Reward Parser (ParseHarborReward)"]
    EXP["Bundle Exporter (ExportHarborBundle / WriteHarborBundleToDirectory)"]
    DRV["HarborTaskDriver (@memberjunction/testing-engine — Contract C/S-2)"]

    IN --> SAFE --> TOML --> VAL --> DIG --> MAP
    MAP --> DRV
    MAP --> EXP
    DRV -->|"logs/verifier/reward.json"| REW
```

---

## Security Limits (`DEFAULT_HARBOR_SECURITY_LIMITS`)

Every limit is caller-overridable via `Partial<HarborSecurityLimits>` and validated by `ResolveHarborSecurityLimits`:

| Limit | Default | Protects Against |
|---|---|---|
| `MaxFiles` | `256` | File-count bombs |
| `MaxFileBytes` | `2 MiB` (`2,097,152`) | Oversized individual files |
| `MaxTotalBytes` | `16 MiB` (`16,777,216`) | Uncompressed total bundle memory exhaustion |
| `MaxPathDepth` | `12` | Path-depth exhaustion |
| `MaxPathLength` | `240` | Cross-platform `MAX_PATH` failures |
| `MaxCompressionRatio` | `100` | Gzip / tar expansion bombs |
| `MaxArchiveCompressedBytes` | `8 MiB` (`8,388,608`) | Oversized `.tar.gz` inputs |
| `MaxJsonDepth` | `8` | Deeply nested `reward.json` stack exhaustion |
| `MaxRewardBytes` | `256 KiB` (`262,144`) | Oversized reward payloads |
| `MaxManifestBytes` | `64 KiB` (`65,536`) | Oversized `task.toml` manifests |
| `MaxTomlDepth` | `6` | Pathological dotted TOML table nesting |
| `MaxTomlLines` | `2000` | Pathological TOML parsing latency |
| `MinTimeoutSec` / `MaxTimeoutSec` | `1` / `7200` | Invalid or unbounded task timeouts |
| `MaxPreviewChars` | `8192` | Bloated UI preview payloads |

---

## API Reference

### Import, Validation & `MJ: Tests` Mapping

| Function | Description |
|---|---|
| `ImportHarborBundleFromDirectory(directoryPath, options?)` | Safely reads a local directory (rejecting symlinks, path traversal, and host artifacts), validates `task.toml` and bundle files, computes the canonical `taskDigestSha256`, and builds a `HarborToMJTestMapping`. |
| `ImportHarborBundleFromFiles(files, options?)` | Runs the same validation and mapping pipeline on an in-memory `HarborBundleFile[]` array. |
| `ImportHarborBundleFromTar(tarBytes, options?)` | Decodes a `.tar` buffer with archive-bomb and entry-type defenses, then validates and maps. |
| `ImportHarborBundleFromTarGz(compressedBytes, options?)` | Decompresses and decodes a `.tar.gz` buffer under `MaxArchiveCompressedBytes` and `MaxCompressionRatio`, then validates and maps. |
| `ValidateHarborBundleFiles(files, options?)` | Validates manifest structure, pinned `@sha256:` image digest policy, air-gapped network policy, file roles, and limits. |
| `BuildMJTestMapping(manifest, taskDigestSha256, instructionMarkdown, validation, bundleFiles?, options?)` | Produces a strongly typed `HarborToMJTestMapping` ready to persist onto an `MJ: Tests` entity (`Name`, `Description`, `InputDefinition`, `ExpectedOutcomes`, `Tags`, `MaxExecutionTimeMS`, `Configuration`). |
| `ClassifyHarborFileRole(relativePath)` | Classifies bundle entries (`manifest`, `instruction`, `verifier`, `solution`, `environment`, `reward`, `asset`, etc.). |

### Export, Digests, Parsing & Path Safety

| Function | Description |
|---|---|
| `ExportHarborBundle(input, limitOverrides?)` | Generates an in-memory `HarborTaskBundle` (`task.toml`, `instruction.md`, optional verifier script, optional `reward.json`, and validated `AdditionalFiles`) from an `MJ: Tests` configuration. |
| `WriteHarborBundleToDirectory(bundle, outputDirectory, limitOverrides?)` | Writes a `HarborTaskBundle` into a new or empty directory (refuses non-empty directories to prevent accidental clobbering). |
| `ComputeTaskDigestSha256(files)` / `ComputeBytesSha256(bytes)` | Canonical deterministic SHA-256 content addressing over normalized bundle paths and file bytes. |
| `ParseHarborReward(content, fileName, options?)` | Safely parses `reward.json` or numeric `reward.txt` under `MaxJsonDepth` / `MaxRewardBytes` with optional `PassThreshold`. |
| `ParseTomlSafe(input, limits)` / `SerializeTomlSafe(doc)` | Bounded TOML parser and serializer with no dynamic code evaluation. |
| `DecodeTarSafely` / `DecodeTarGzSafely` | Streaming-bounded archive decoders that reject symlinks, device nodes, and traversal paths. |
| `ReadDirectorySafely`, `SanitizeBundleFiles`, `ValidateArchiveEntries`, `NormalizeBundlePath`, `IsPathContained`, `IsHarborHostArtifactPath` | Path normalization and host-artifact filtering primitives. |

---

## Usage Examples

### Programmatic Import, Reward Parsing & Export

```typescript
import {
    ImportHarborBundleFromDirectory,
    ParseHarborReward,
    ExportHarborBundle,
    WriteHarborBundleToDirectory,
} from '@memberjunction/testing-harbor';

// 1. Inertly validate & import a Harbor task bundle directory
const imported = ImportHarborBundleFromDirectory('./my-harbor-task', {
    RequirePinnedImage: true,
    RequireAirGappedNetwork: true,
    IncludePreviews: true,
});

if (!imported.Validation.IsValid || !imported.Mapping) {
    throw new Error(`Invalid bundle: ${imported.Validation.Issues.map((i) => i.Message).join('; ')}`);
}

console.log('Task digest:', imported.Validation.TaskDigestSha256);
console.log('Mapped MJ: Tests name:', imported.Mapping.Name);

// 2. Parse verifier reward output safely
const reward = ParseHarborReward('{"score": 1.0, "passed": true}', 'reward.json', {
    PassThreshold: 1,
});

// 3. Export an MJ: Tests Harbor configuration into a clean directory
const bundle = ExportHarborBundle({
    Name: imported.Mapping.Name,
    Description: imported.Mapping.Description,
    Configuration: imported.Mapping.Configuration,
    NetworkPolicy: 'none',
});
WriteHarborBundleToDirectory(bundle, './exported-harbor-task');
```

### CLI Workflow (`mj harbor`)

Harbor commands live at the top-level `mj harbor` namespace (backed by `HarborCommand` in [`@memberjunction/testing-cli`](../CLI/README.md)):

```bash
# Validate a directory, .tar, or .tar.gz bundle
mj harbor validate ./my-task --require-pinned-image --require-air-gapped --json

# Import bundle into MJ: Tests mapping JSON (ready for Explorer Import / Export preview)
mj harbor import ./my-task --out ./mapped-test.json --include-previews --require-pinned-image --require-air-gapped --json

# Export a mapping JSON into a new or empty directory
mj harbor export ./mapped-test.json --out ./exported-bundle --network-policy none

# Parse and threshold-check a verifier reward file
mj harbor reward ./logs/verifier/reward.json --threshold 1 --json
```

### MJ Explorer UI Workflow

Harbor import/export is available directly inside the Testing App without occupying a top-level nav tab:
- **Testing App → `Explorer` → `Import / Export`** — opens the `mj-harbor-import-preview` slide-panel to paste `mj harbor import <path> --json` output and inspect `taskDigestSha256`, sandbox image digest, network policy, validation findings, bundle files, and target `MJ: Tests` mapping.
- **`MJ: Test Suites` Form → `Export ▾` → `Harbor Import / Export`** — opens the same Harbor bundle preview and export dialog from any suite record.

---

## Build & Test

```bash
cd packages/TestingFramework/Harbor
pnpm run build
pnpm test
```

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.
