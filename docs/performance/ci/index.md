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
| Above the configured split threshold (540 seconds) | Check Vitest eligibility and compare whole versus partitioned test IDs and outcomes. |

The provisional estimate only affects where a whole package runs. Selection, worker count and split eligibility remain independent. Already split suites do not produce whole-package timings. Review their actual legs separately. A local dry run found 19 unweighted packages among 372 test tasks. That alone does not say any of them are slow.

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

## Local verification

```sh
pnpm exec vitest run --config .github/scripts/vitest.config.mts
```
