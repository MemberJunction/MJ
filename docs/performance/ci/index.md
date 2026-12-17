# CI performance

[Performance index](../index.md) · [Unit workflow](../../../.github/workflows/test.yml) · [Integration workflow](../../../.github/workflows/integration.yml)

The goal is to finish broad PR checks in 10–15 minutes while preserving coverage, test isolation, validation and failure reporting. Track elapsed time and aggregate runner use separately. A change that saves a developer ten minutes can cost substantially more compute.

## What we measured

| PR sample | Overall | Runner-minutes | Unit workflow | Integration workflow |
| --- | ---: | ---: | ---: | ---: |
| [#7770](https://github.com/MemberJunction/MJ/pull/7770) · before the CI changes | 49m 33s | 304.03 | [48m 22s](https://github.com/MemberJunction/MJ/actions/runs/49438668144) | [49m 33s](https://github.com/MemberJunction/MJ/actions/runs/49438668084) |
| [#7832](https://github.com/MemberJunction/MJ/pull/7832) · full test matrix | 17m 55s | 298.62 | [17m 01s](https://github.com/MemberJunction/MJ/actions/runs/49633093101) | [17m 43s](https://github.com/MemberJunction/MJ/actions/runs/49633092879) |
| [#7843](https://github.com/MemberJunction/MJ/pull/7843) · broad affected scope on eaf6a4f | 29m 46s | 318.22 | [29m 46s](https://github.com/MemberJunction/MJ/actions/runs/49677093446) | [26m 56s](https://github.com/MemberJunction/MJ/actions/runs/49677093327) |
| [#7841](https://github.com/MemberJunction/MJ/pull/7841) · full matrix on eaf6a4f | 26m 21s | 327.15 | [26m 21s](https://github.com/MemberJunction/MJ/actions/runs/49677544979) | [23m 22s](https://github.com/MemberJunction/MJ/actions/runs/49677544974) |

Each row is one observed revision. Elapsed time spans first workflow creation through last completion. Runner-minutes sum occupied job seconds divided by 60, before billing rounding. The PRs exercised different code and cache conditions. From #7770 to #7841 elapsed time fell 46.8% while runner use rose 7.6%. Repeat on comparable work before attributing a change to a particular optimization.

- [#7815](https://github.com/MemberJunction/MJ/pull/7815) fixed SQL Server restore mappings. A warm restore plus migration took 1m 02s instead of 7m 51s.
- [#7819](https://github.com/MemberJunction/MJ/pull/7819) distributed SQL Server tests. [#7822](https://github.com/MemberJunction/MJ/pull/7822) split long unit suites. [#7832](https://github.com/MemberJunction/MJ/pull/7832) reduced the build cache transferred per unit worker from 3.21 GB to 150 MB.
- [#7840](https://github.com/MemberJunction/MJ/pull/7840) expanded the pool for broad affected PRs. [#7817](https://github.com/MemberJunction/MJ/actions/runs/49649539012) and [#7843](https://github.com/MemberJunction/MJ/actions/runs/49677093446) had matching build and type-check hit counts. Unit time went from 43m 45s on eight workers to 29m 46s on 18. Runner use went from 173.47 to 193.35 minutes. The slowest worker finished 5m 59s sooner. The build was also faster.
- [#7841](https://github.com/MemberJunction/MJ/pull/7841) reduced six setup jobs from 7.73 to 2.52 runner-minutes and overlapped full PR spec checking with units. Both database lanes retained all 211 test outcomes. During validation, IT90 failed once on PostgreSQL and IT238 revealed a real saved-view delete race on SQL Server. Both database gates passed on the final version, including six IT238 checks on each.

## Daily timing report

Open [CI performance](https://github.com/MemberJunction/MJ/actions/workflows/ci-performance.yml) for the daily summary or run the following at the root with Node 24 and a signed-in GitHub CLI.

```sh
node .github/scripts/ci-performance.mjs
```

For each workflow the report looks at up to 20 successful pushes to `next`, excludes retries and compares the latest three usable runs with the five before them. It compares only matching active job names, including the number of workers. It waits for enough history after a layout change. A missing step suppresses the corresponding metric. Partial job listings fail the measurement.

A warning needs a median increase of at least 20% and at least one minute, or five runner-minutes for aggregate time. These are investigation thresholds. They never change a functional verdict. Open the linked runs and compare the cache hits, build scope, worker times and last finishing job before diagnosing a regression. The report needs read access only and uses job metadata.

## Unit test distribution

On green pushes and scheduled runs on `next`, CI saves successful uncached whole-package test durations. The [planner](../../../.github/scripts/plan-test-shards.mjs) uses up to five measurements from the past 14 days. Existing package estimates stay within 25% of the checked-in weight. A suite needs at least three distinct observations and a strict majority above the threshold to appear in the build summary.

| Signal | Action |
| --- | --- |
| No static weight and at least 60 seconds | Use a provisional placement estimate capped at the split threshold. Review the package for addition to the weight file. |
| More than 25% and at least 60 seconds above the static weight | Check for newly slow tests and refresh the static estimate if warranted. |
| Above the configured split threshold (240 seconds) | Check Vitest eligibility and compare whole versus partitioned test IDs and outcomes. |

The provisional estimate only affects where a whole package runs. Selection, worker count and split eligibility remain independent. Already split suites do not produce whole-package timings. Review their actual legs separately. A local dry run found 19 unweighted packages among 372 test tasks. That alone does not say any of them are slow.

### Using spare capacity on broad runs

The 18-worker plan can split up to three eligible packages into halves. Historically these six workers often finished early while a whole package kept the workflow open. Each can now take a small group of whole packages before running its half alone. The planner limits that group to a third of a normal worker's estimated whole-package load and excludes heavy suites (200 seconds or more). Two packages can run concurrently in the first group. A failure there still fails the job after the split test runs.

We replayed ten broad runs and held back four more for validation. Both schedules ran exactly the same whole packages and split halves. Each simulation varied whole-package order 100 times. It used observed package times where available, static estimates otherwise, three seconds per task, 145 seconds for setup and another 15 seconds for a second Turbo invocation. The median modeled reduction in the longest worker was 47 seconds on the initial sample and 47.5 seconds on the holdout (21–67 seconds). The latter cost an estimated 3.8 more runner-minutes. Other workflows can absorb all of the elapsed improvement.

The validation runs were [49640217742](https://github.com/MemberJunction/MJ/actions/runs/49640217742), [49709417734](https://github.com/MemberJunction/MJ/actions/runs/49709417734), [49698010367](https://github.com/MemberJunction/MJ/actions/runs/49698010367), [49695127449](https://github.com/MemberJunction/MJ/actions/runs/49695127449).

On runners with at least four CPUs, an isolated AI Agents half can use four Vitest workers. Whole-package concurrency stays at two packages with the existing package limits. Memory-intensive Angular suites and packages that set their own lower limits keep them. Compare the Vitest duration of each half separately from its whole job, which now includes other tests.

Local trial on AI Agents with `CI=true` and `--shard=1/8` (46 files, 793 passes). All four runs matched on file, test name and result. The host had more cores than a standard runner. Peak RSS sums sampled processes and can double-count shared memory.

| Vitest workers | Transform cache | Elapsed | Peak RSS |
| --- | --- | ---: | ---: |
| 2 | Default | 40.78s | 3,766 MiB |
| 4 | Default | 21.30s | 5,039 MiB |
| 2 | Warm filesystem | 31.56s | 2,820 MiB |
| 4 | Warm filesystem | 18.06s | 4,261 MiB |

The warm cache required about 101 MiB for this sample alone. The table excludes cache creation and transfer. Keep the default on hosted runners unless a trial including those costs shows a benefit.

### Overlapping type checks with unit tests

On ten pushes to `next`, the build spent a median 138 seconds on spec type checks. The native ESM job had enough time before the last worker finished to absorb those checks in all ten runs. This is potential headroom on pushes. PRs already ran the checks in that job.

The mandatory ESM job now runs `test:types` after materializing the build on every event. Only pushes and scheduled runs on `next` publish the separate `turbo-types-v1` cache. It contains the current spec tasks and any additional builds they need. A missing cache causes Turbo to do the work. Verify that a type error fails the required check, the next push seeds these entries and a later run reuses them. Track total runner use as well as the time until workers start.

### Unit test cache inputs

On [the push after #7845](https://github.com/MemberJunction/MJ/actions/runs/49695508448/job/153081591180), 332 of 333 test tasks hit the cache. AI Agents alone took 539 seconds of the 550-second step. Its [Turbo inputs](../../../packages/AI/Agents/turbo.json) now name the limits inventory CSV and sweep script individually. A local `pnpm exec turbo run test --filter=@memberjunction/ai-agents --dry=json` showed that editing the twelve unrelated documentation and CI files together kept the same test hash. Editing either limits file changed it.

The [root input guard](../../../.github/scripts/check-turbo-root-inputs.mjs) checks literal paths under `docs/` and `.github/`. Use a recursive directory input for scans or computed filenames. If the sweep starts loading local helpers, include them in the test inputs and update the guard test that checks its imports. The live sweep still scans package sources and runs independently in CI.

## Integration test distribution

The [offline replay](../../../.github/scripts/integration-shard-audit.mjs) calls the production partitioner. It checks exact historical server test identities and order, keeps explicit overrides and excludes ordered client work and the isolated benchmark. It learns from earlier SQL Server timings and scores later runs on both databases. Run the committed example on this suite revision with Node 24.

```sh
node .github/scripts/integration-shard-audit.mjs docs/performance/ci/server-seconds.json 49671129250
```

The [input](server-seconds.json) contains run IDs and durations in seconds. For fresh data, invoke the script with `--collect` followed by the Actions integration run IDs and redirect stdout to a new JSON file. Use runs with the same test roster and production assignments. Pick the first later run ID as the second replay argument. Use only independent holdouts for the rollout decision. A roster change requires collecting a new sample.

| Trial on 163 server tests | Training runs | Held-out runs | Median change in longest modeled shard |
| --- | ---: | ---: | ---: |
| SQL Server, nine shards | 18 | 7 | 9.478s slower |
| PostgreSQL, three shards | Same candidate | 4 | 6.922s slower |

**Keep the existing weights.** The model sums historical test durations, excluding startup, contention and the rest of the workflow. A modeled improvement would still require hosted verification of both databases and coverage before rollout.

## Cold build experiment

The [trial](../../../.github/workflows/ci-cold-build-trial.yml) uses standard runners for a serial control, two concurrent builds and a final aggregate. It runs on manual dispatch or a same-repository PR that changes the trial workflow itself. Ordinary builds and publishing are independent.

Both paths run the original root build and verify the regenerated manifests. The aggregate checks task identity, dependency edges and hashes and requires local hits for the first phase. Only same-attempt archives and a task inventory travel between workers. Compare the control with the full interval from first parallel worker start through aggregate completion, including setup and transfer. Sum all three candidate jobs when reporting runner use. A faster compilation phase alone cannot justify switching production.

### Hosted result

In [the first trial](https://github.com/MemberJunction/MJ/actions/runs/49685194824), the standard build finished 19 seconds sooner and used 12 fewer runner-minutes. Keep the current production build. The small time difference is within ordinary runner variation. The extra runner cost is substantial.

| Cold path | Elapsed | Runner-minutes |
| --- | ---: | ---: |
| [Standard](https://github.com/MemberJunction/MJ/actions/runs/49685194824/job/153044588697) | 16m 34s | 16.57 |
| [Split with final verification](https://github.com/MemberJunction/MJ/actions/runs/49685194824/job/153051741720) | 16m 53s | 28.57 |

The [server worker](https://github.com/MemberJunction/MJ/actions/runs/49685194824/job/153044588291) built 263 tasks in a 13m 09s job. The [Angular worker](https://github.com/MemberJunction/MJ/actions/runs/49685194824/job/153044588724) built 155 tasks in 11m 44s. They duplicated 51 tasks. After a two-second gap the final job took another 3m 41s. It restored all 367 first-phase tasks from those archives and passed the regenerated manifest checks. The Angular worker reported three prebuild fallbacks because the CLI was unavailable until the final job. Matching hashes and clean committed manifests alone cannot establish byte-for-byte equality for every output.

## Overlapping merges and cache availability

On [one PR build](https://github.com/MemberJunction/MJ/actions/runs/49685194770/job/153044663145), all 367 first-phase package names and hashes matched the [push build](https://github.com/MemberJunction/MJ/actions/runs/49683343536/job/153038243666) for its base. The PR restored an older cache at 00:39:46 UTC on December 16, 2026. It reused 109 tasks and ran 258 again. The new cache was ready at 00:45:31. Only nine seconds separated the end of the push postbuild from the start of PR cache lookup.

In a sample of 170 PR unit workflows and 27 pushes over approximately 24 hours, 25 first-attempt PR builds succeeded after starting and checking the cache while a push was still preparing its seed. We compared cache misses with first-phase package names and hashes on each overlapping push. Only three PR builds had matching misses and looked up the cache after the push postbuild finished. The windows for early publication were 9, 91 and 241 seconds for 258, 7 and 275 matching misses respectively. These are potential cache hits. Realizing them would also require validation and upload to finish during that window.

Keep merges independent. Before introducing an extra cache publication, measure the time it becomes available, effective cache hits, runner time and transfer cost across multiple overlapping merges. Preserve type checks and the existing verified cache fallback.

## Incremental builds across revisions

The unit build and the integration build planner prefer the seed for the PR's base commit and fall back to the latest available seed. After both manifest gates pass, a full `next` build publishes the current Turbo build archives before planning the test shards. It verifies availability by exact key before publishing the index or asking workers to share that upload. If verification fails, workers use the run-scoped handoff and retry fallback. On [a representative push](https://github.com/MemberJunction/MJ/actions/runs/49934505128/job/153906435167) the old order spent 27 seconds between manifest verification and the start of seed upload. Earlier publication cannot help PRs that already started compiling.

On same-repository PRs, the [restore action](../../../.github/actions/restore-pr-build-cache/action.yml) adds a small cache from the last build of that PR. The shared integration producer can use it too. Only the unit build writes it. Each successful Turbo build phase contributes complete archive and metadata pairs under their original hashes. The [helper](../../../.github/scripts/pr-build-cache.mjs) checks a digest on restore, never overwrites the base, and leaves test and spec results out. A cold build remains the fallback. The shard planner still estimates cold tests using the original base seed alone.

- The key separates PR, platform, Node version, setup and root tools. The task hash handles package and dependency changes. No PR gets remote-cache write credentials.
- The PR cache retains up to 96 MiB of files, prioritizing prior compile time per byte. It skips empty uploads and entries already restored in full. When work exceeds the cap, a 64-byte digest of the candidate and selected hashes prevents small timing variations from forcing a new upload if space permits. The cleanup on `next` retains one entry per PR for the 16 most recently updated PRs. This bounds the payload to 1.5 GiB after successful cleanup, before archive overhead. Concurrent runs can temporarily exceed it.
- The build summary reports reused hashes, eligible hashes and bytes staged. Compare the first and subsequent pushes of a PR with comparable changes. Check the slowest workflow, total job seconds and transfer time separately. A task hit outside the critical path can save compute without shortening the PR.

### Controlled replay

Across two revisions of #7817 ([earlier](https://github.com/MemberJunction/MJ/actions/runs/49927671377/job/153882749244), [later](https://github.com/MemberJunction/MJ/actions/runs/49937185664/job/153915675246)), 62 of 327 first-phase misses had the same package and hash as an earlier compilation. We used those package names to model a repeat push on `0249f1769d`. Its standard first phase included 61 of them. The other 310 archives were available in both conditions. We cleared generated outputs for those 61 packages between builds and verified the graph and hashes for all 371 tasks. The sequence was base, incremental, incremental, base.

| Local first phase | Reused | Seconds | Extra cache |
| --- | ---: | ---: | ---: |
| Base only | 310/371 | 25.26, 14.80 | 0 |
| Base plus PR archives | 371/371 | 4.51, 4.24 | 6.82 MiB |

The digest of the 3,091 output files in those 61 packages matched across all four runs. Timings include local validation and copying. They exclude network transfer, installation, postbuild and tests. These runs measure a controlled local case. They cannot predict a full PR's bill or speedup.

We also replayed the full `pnpm run build` at `49a78a3fc9` (#7817 merged), starting each run from the same `0249f1769d` cache with generated outputs moved aside. All 39,372 files in the resulting `dist` directories matched by path and SHA-256. This is a best case for reuse because the source stayed identical. All times include manifest regeneration and local cache preparation, with one run per condition.

| Local build | First phase hits | Postbuild hits | Extra cache | Elapsed |
| --- | ---: | ---: | ---: | ---: |
| Previous base | 50/371 | 335/339 | None restored | 170.85 s |
| Base and 96 MiB allowance | 368/371 | 339/339 | 94.84 MiB | 38.10 s |
| Base and 128 MiB allowance | 371/371 | 339/339 | 125.11 MiB | 31.05 s |

On the 96 MiB replay, timing noise reordered three excluded tasks and triggered another upload. Replaying those same summaries and archives with the selection digest retained 322 hits and skipped that upload.

### Cache size and growth

Across 41 pairs of successful builds on the same branches, 13 pairs had at least one repeated miss. In total, 1,527 of 7,122 later first-phase misses repeated the same package and hash. We could map 1,523 of those to local package sizes and compile times. Ranking by compile time per byte gave these estimates before eviction, intervening builds, network costs or changes to the setup key.

| Budget per PR | Repeated misses covered | Last 15 pairs | Total modeled uploads |
| --- | ---: | ---: | ---: |
| 64 MiB | 1,470 | 270/274 | 1,922 MiB |
| **96 MiB** | **1,515** | **272/274** | **2,681 MiB** |
| 128 MiB | 1,523 | 274/274 | 3,238 MiB |

Keep 96 MiB while the larger cap buys only eight more potential hits for 557 MiB of additional uploads. Recheck this tradeoff as the repository grows. Pair successive successful PR builds, match actual first-phase misses by package and Turbo hash, then pack the earlier build's entries under each budget using their metadata duration and archive size. Compare against later misses and record occupied runner time. A build hit can save seconds on multiple workers, or none on the critical path.

### Dependency store reuse

The [store key](../../../.github/actions/mj-setup/store-key.mjs) includes the pinned package manager and all pnpm v9 lockfile content except the workspace importer map. Package resolutions, settings, overrides, patches and snapshots still invalidate it. An unrecognized layout falls back to hashing the entire lockfile. Every install still uses `--frozen-lockfile` to resolve actual workspace links and fetch missing packages. Only the pnpm store is cached. No PR can write the shared store.

In 90 first-parent lockfile revisions on `next` from November 7 to December 16, 2026, distinct keys fell from 90 to 22 and 65 of 89 consecutive revisions could share the same key. A snapshot of 14 existing Linux x64 store caches on `next` totaled 10.94 GB. Seven archives (5.47 GB) would have shared an earlier key. This estimates avoidable uploads and storage. It excludes one-time rotation of setup-dependent caches, eviction, per-job downloads and billing rounding.

To verify resolution, we installed the workspace manifests, vendored tarball and patch files from `5d69edd6cb` and `c02df5f277` in separate empty directories against a populated local store. Both `pnpm install --offline --ignore-scripts --frozen-lockfile` runs used the same key and downloaded zero packages. Only the newer workspace linked the two newly declared dependencies, `ng-pages` and `ng-brand-kits`. The offline probe isolates dependency linking. Hosted builds still run their existing install scripts.

### Sharing Git objects across unit workers

In six recent 18-worker runs the median checkout step per worker ranged from 16 to 61.5 seconds. Five runs used between 17.18 and 18.65 runner-minutes on checkout alone. [The first run of #7878](https://github.com/MemberJunction/MJ/actions/runs/49950528451) spent 17.62 runner-minutes on checkout and 14.75 on dependency setup.

For same-repository PRs the build prepares a single Git pack of the tested commit and its tree before installing dependencies. Only multi-worker plans upload it. The key includes the run and attempt, has no prefix fallback and is removed in cleanup. Each worker checks the digest, imports the objects in an empty temporary repository, verifies shallow connectivity and supplies the matching PR ref. The existing checkout action still fetches the merge ref and writes all files. A missing, mismatched or unusable pack leaves the ordinary checkout path available. No Git configuration, credentials, hooks or parent commits travel in the pack.

Local verification compared all 35,358 tracked paths, modes and object IDs at `0d534094a1`. Both checkouts had depth one. With only a detached HEAD, Git fetched a second pack in 15.63 s. With the matching PR ref it advertised the commit during negotiation and fetched no additional objects in 0.087 s. The [fixture](../../../.github/scripts/__tests__/unit-shard-checkout.test.mjs) checks that negotiation and materialization, including failure paths. These local fetch timings exclude the pack transfer. For a hosted comparison, add the producer's pack and save times to the workers' restore, verification and checkout times. Include all workers for runner cost and the slowest worker for elapsed time. Compare against standard checkout, including both fast and slow Git fetches.

### Compiler state experiment

Run `node .github/scripts/ci-compiler-reuse.mjs 3` after installation. This uses temporary copies of MJGlobal and SQLDialect to change an upstream implementation while keeping its declarations stable, then removes an export to verify downstream errors. In three trials the median downstream compile took 698 ms with a complete prior output directory vs 1,067 ms clean. The experiment excludes the cost of restoring the directory.

A separate local check of 13 plain TypeScript packages matched 5,113 outputs. In three deliberately damaged copies, a compiler with a prior build-info file exited successfully despite missing, modified and obsolete outputs. Leave `^build` and test hashes intact. Before enabling compiler-state reuse in a gate, require a verified full output inventory, identical local inputs and configuration, and an empty destination on any mismatch. Continue running the real compiler and compare clean outputs and diagnostic results under dependency changes.

## Local verification

```sh
pnpm exec vitest run --config .github/scripts/vitest.config.mts
```
