# @memberjunction/testing-harbor

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [ca5e5af]
- Updated dependencies [68dde59]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [5c4b582]
- Updated dependencies [e2e3f20]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 7b4afd3: Add `HarborTaskDriver` (Contract C/S-2) strictly over `SubstrateSandboxProvider` and register the `Harbor Task` record in `metadata/test-types/`. Enforces fail-closed image digest and CPU/memory template verification in `SubstrateSandboxProvider`, derived template names, rejection of arbitrary `sourceSnapshotTag`, strict host-only Substrate endpoint/atespace/template resolution (rejecting unauthorized `config.substrate` keys), digest-verified bundle storage in `BuildMJTestMapping` with instruction delivery to the agent and `tests/` materialization only into the verifier, bounded path-safe agent-to-verifier output artifact transfer, authoritative reward-file grading (removing stdout fallback and verifying exit codes), empty `targetLogId` for `TestRun.TargetLogID` compatibility, infrastructure classification for null exit codes, faithful `sourceAttribution` provenance, `verifier.TimeoutSec` enforcement, unit regression tests, and deterministic integration bundle `IT249`.
- 0f43caf: Consolidate Testing Workbench navigation into a single-level Explorer App Nav (`Overview`, `Explorer`, `Runs`, `Benchmarks`, `Analytics`, `Review & Judges`, `Canaries`), generalize MJ Bench into a metadata-driven `Benchmarks` workspace auto-loaded via `Testing.GetBenchmarkLeaderboard` with suite-scoped Pareto and Matrix views, move Harbor import/export into Explorer and Suite Form menus, feature-gate unconfigured Eval Architect chrome, wire `EvaluationPreferencesService` in Runs and Test Suite Runs, guard `PromptEvalDriver` persisted `TargetLogID`, purge superseded dogfood benchmark metadata, and polish Testing/Rubric forms and documentation.

  Notable type updates:
  - `TestRunSummary.score` is now `number | null` so in-progress (`Running`) runs are not coerced to `0`.
  - Aligned exported helper property casing in `@memberjunction/testing-cli` `mj-bench.ts` (`BuildTargetScoresResult.TargetScores`, `BenchmarkTargetMatch.Target` / `Source`) to MJ PascalCase conventions.

### Patch Changes

- eedf365: Add Contract C Slice C/S-1 inert Harbor task bundle interoperability: `@memberjunction/testing-harbor` with strongly-typed `task.toml` parsing and validation, deterministic length-prefixed SHA-256 `taskDigestSha256` calculation, safe `reward.json` / `reward.txt` parsing, strict path-traversal/symlink/hardlink/archive-bomb defenses (including bounded pure-TS tar/tar.gz decoding), `MJ: Tests` `Configuration.harbor` import/export mapping, `mj harbor` CLI commands, and the standalone L1/L2 `<mj-harbor-import-preview>` widget using semantic `--mj-*` tokens and `mjButton` with zero untrusted code execution.
- Updated dependencies [d0ba4d4]
- Updated dependencies [3aa674d]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [bdff0b8]
- Updated dependencies [e8b98e6]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [5b4b46c]
- Updated dependencies [85a5a81]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [cd5a96a]
- Updated dependencies [05c4a9f]
- Updated dependencies [e0b6b7c]
  - @memberjunction/core-entities@6.3.0-edge.8
