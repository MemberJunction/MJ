[MJAPI scaling efficiency](index.md) / Advisory telemetry

# CPU cost of advisory telemetry

For a repeated 100-row cache hit, the median paired reduction in CPU spent recording and analyzing the telemetry event was **68.7%**. This isolates the MJCore component. The experiment did not execute a GraphQL request, read the cache, or measure browser rendering. The study's target of a 10% CPU reduction for a complete cached read still needs an end-to-end comparison.

## Follow-up on repeated findings

A later experiment in `773e450dff` checks suppression before collecting overlap details or formatting a duplicate batch. It also skips the intermediate filtered array for a single entity. Seven alternating pairs of 60,000 events each reduced median paired CPU by **5.1%** for a registered engine hit, **3.2%** for a miss and **3.9%** for a one-entity batch. Insight counts matched. This compares with `42ec2c856c` after the earlier optimizations. The percentages cannot be added to the earlier result. A shorter pilot without the array change was inconsistent, especially for misses and batches. Both samples are in the [implementation kit](MJAPI-implementation-evidence.zip).

## What changed

[TelemetryManager](../../../../packages/MJCore/src/generic/telemetryManager.ts) now checks the existing suppression window before doing expensive work on repeated insights. For a same-entity suggestion, it checks for three distinct fingerprints before collecting the full event list. Repeated calls with a single fingerprint no longer allocate an array of matches and a set on every call. The sequence rule still checks completion times, calling sites and event order whenever a finding can be emitted.

A bounded index of per-entity fingerprint counts was faster in an exploratory run. It could miss a real finding when a caller edited a previously recorded event's parameters. The chosen implementation reads the existing 1,000-completion window directly. It keeps no index between events. Exempt entries still occupy slots. Plugins receive the original eager snapshot, which also provides a reference implementation for comparison. Telemetry settings, redaction, listeners and reset behavior are unchanged.

## Event history measurements

Apple M5 Max, macOS arm64, Node 24.14.0. Each cell in the middle columns is the median process CPU time in microseconds for one `StartEvent` and `EndEvent` pair. Each percentage is the median of seven paired percentage reductions, with process order reversed on alternate rounds. The two statistics need not give the same ratio. Each process warmed up for 12,000 events and timed 20,000 more with the default 10,000-event history full.

| Synthetic input | Before, µs | After, µs | Paired reduction | Range | Insights per process |
| --- | ---: | ---: | ---: | ---: | ---: |
| Same server-side single view | 71.66 | 21.70 | 68.7% | 66.1–72.3% | 2 |
| Two entities with four filters each | 74.32 | 12.21 | 83.7% | 81.2–84.6% | 5 |
| One-view batch used by the client | 15.35 | 11.33 | 25.1% | 18.4–31.6% | 1 |
| Single view with analysis off, recording on | 10.33 | 10.21 | 1.6% | −4.9–13.1% | 0 |

The control varied in both directions. Neither version runs the analysis code when analysis is disabled. The mixed trace repeatedly qualifies for both suggestions, so the early suppression check avoids more work there. These short, high-repetition traces favor suppression. A workload with infrequent calls, fresh entities or a custom analyzer may benefit less.

## Full-history retention

A second experiment isolated a different cost. When history reached 10,000 events, each new event created a new array holding the last 10,000 references. In a three-way pilot, the median CPU cost with analysis off was 10.79 µs for the original slice, 9.52 µs for splice, and 3.63 µs for removing the oldest event with shift. A nested completion made a naive shift lose an event from the outer analyzer’s snapshot. The regression test failed on that version. The final implementation uses shift only when one event needs to be retired and no analyzer is reading this history. A nested call or a larger trim still uses slice.

Seven alternating pairs against the previous implementation at `7ba9d55db1` measured the following additional improvements, using the same full-history fixtures. All 21 pairs improved. The original study above and this follow-up ran at different times. Their percentages should not be added.

| Recording and analysis | Previous µs/event | Current µs/event | Median paired reduction |
| --- | ---: | ---: | ---: |
| Same single view | 23.80 | 17.04 | 28.5% |
| Two entities with four filters each | 11.99 | 5.10 | 58.9% |
| Analysis off, recording on | 10.36 | 3.58 | 64.8% |

The four-revision replay matched 6,259 completions, 12,518 lifecycle notifications and 1,764 ordered findings without engine loads. The populated registry yielded 1,870 identical findings across all four revisions. The implementation kit includes `telemetry/retention.sh`, its samples and `telemetry/parity.sh`. The inline historical listing below describes the first measurements.

## Engine registry measurements

The first comparison used no registered engine loads. A separate comparison held the history optimization constant and populated [BaseEngineRegistry](../../../../packages/MJCore/src/generic/baseEngineRegistry.ts) with one engine per synthetic entity. Previously, each eligible single view requested a copy of the entire registry and then selected a single entry. The built-in overlap analyzer now asks for that entry directly. It preserves case-sensitive matching and engine order. Plugins and older registry bridges retain the full-map path.

The same repeated single-view test ran in seven alternating pairs for each fixture. A match means the registry contained the queried entity, `MJ: Users`. All 21 pairs favored the targeted lookup. The selected registry sizes illustrate how cost changes with size. They are synthetic fixtures. The percentages from these two experiments cannot be added.

| Tracked entities | Full map, µs | One lookup, µs | Paired reduction | Range | Insights per process |
| --- | ---: | ---: | ---: | ---: | ---: |
| 50, match | 25.09 | 22.29 | 10.1% | 5.3–15.3% | 3 |
| 300, match | 35.66 | 21.99 | 36.8% | 33.3–40.4% | 3 |
| 300, no match | 33.77 | 21.40 | 37.1% | 32.0–38.4% | 2 |

## Verify

Run the [window regression tests](../../../../packages/MJCore/src/__tests__/telemetry.analyzerWindow.test.ts) with `cd packages/MJCore && pnpm exec vitest run src/__tests__/telemetry src/__tests__/providerBase.batchTelemetry src/__tests__/baseEngineRegistry`. They compare complete ordered findings, events, lifecycle notifications and patterns with the eager path, including trim, expiry, re-enabling, mutations and redaction.

For the CPU comparison use a checkout with MJCore and its dependencies built. Run this Bash block from the repository root on Node 24. It loads the baseline and candidate TypeScript in separate processes with the same dependencies. The Node loader selects the telemetry and engine registry modules in memory. The two historical commits in the script must be available to Git. Suppression windows should outlast each process's workload. The assertions flag an unexpected insight count or retained event count.

```bash
set -eu
scratch=$(mktemp -d)
cat > "$scratch/run.mjs" <<'JS'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

// Run from the repository root with Node 24 and built MJCore dependencies.
const [version, mode, count = '0', match = 'no'] = process.argv.slice(2)
const revisions = {
  original: '291006cbcc9d3008a1091685272f95241a7a40c2',
  window: '7574a356414cf7da72f999a32c84170d0317215d',
}
assert(['original', 'window', 'current'].includes(version))
assert(['single', 'mixed', 'batch', 'disabled'].includes(mode))
const tracked = Number(count)
const hit = match === 'yes'
function read(name) {
  const file = 'packages/MJCore/src/generic/' + name + '.ts'
  return version === 'current'
    ? readFileSync(file, 'utf8')
    : execFileSync('git', ['show', revisions[version] + ':' + file], { encoding: 'utf8' })
}
const core = pathToFileURL(process.cwd() + '/packages/MJCore/dist/index.js')
const ts = createRequire(core)('typescript')
const compilerOptions = { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, useDefineForClassFields: false }
const source = ts.transpileModule(read('telemetryManager'), { compilerOptions }).outputText
const regSource = ts.transpileModule(read('baseEngineRegistry'), { compilerOptions }).outputText
const registryURL = new URL('generic/baseEngineRegistry.js', core).href
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === registryURL && specifier.startsWith('.') && !specifier.endsWith('.js')) specifier += '.js'
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url === registryURL) return { format: 'module', source: regSource, shortCircuit: true }
    return url === new URL('generic/telemetryManager.js', core).href
      ? { format: 'module', source, shortCircuit: true } : next(url, context)
  }
})
const { TelemetryManager, BaseEngineRegistry } = await import(core.href)
if (tracked) {
  const registry = BaseEngineRegistry.Instance
  registry.ClearEntityLoadTracking()
  for (let i = 0; i < tracked; i++) {
    registry.RecordEntityLoad('Engine' + i, hit && i === 0 ? 'MJ: Users' : 'MJ: Fixture ' + i)
  }
  assert.equal(registry.GetEntityLoadTrackingMap().size, tracked)
}
const tm = TelemetryManager.Instance
measure()

function measure() {
  tm.Reset()
  tm.UpdateSettings({ enabled: true, analyzers: { enabled: mode !== 'disabled', dedupeWindowMs: 30000 } })
  console.info = () => {}
  const single = {
    EntityName: 'MJ: Users', ViewID: undefined, ViewName: undefined, AlternateBaseView: undefined,
    ExtraFilter: undefined, OrderBy: 'Name', ResultType: 'simple', MaxRows: 100, StartRow: 0,
    AfterKey: undefined, CacheLocal: true, _fromEngine: undefined, Exempt: undefined, ExemptReason: undefined
  }
  const mixed = Array.from({ length: 16 }, (_, i) => ({
    ...single, ExtraFilter: 'Status=' + i % 4, EntityName: i < 4 ? 'MJ: Users' : 'MJ: AI Prompts'
  }))
  const batch = { BatchSize: 1, Entities: ['MJ: Users'], OrderBys: ['Name'], StartRows: [0], Filters: [undefined] }
  function simulate(count) {
    for (let i = 0; i < count; i++) {
      const client = mode === 'batch'
      const params = client ? batch : mode === 'mixed' ? mixed[i % 16] : single
      const id = tm.StartEvent('RunView', client ? 'ProviderBase.RunViews' : 'ProviderBase.RunView', params, 'fixture')
      tm.EndEvent(id, { cacheHit: true, cacheStatus: 'hit', resultCount: 100 })
    }
  }
  simulate(12000)
  global.gc()
  const start = process.cpuUsage()
  simulate(20000)
  const delta = process.cpuUsage(start)
  const stats = tm.GetStats()
  assert.equal(stats.activeEvents, 0)
  assert.equal(stats.totalEvents, 10000)
  assert.equal(stats.totalInsights, { single: 2, mixed: 5, batch: 1, disabled: 0 }[mode] + (hit && mode === 'single' ? 1 : 0))
  tm.Reset()
  assert.equal(tm.GetStats().totalEvents, 0)
  console.log(JSON.stringify({ version, mode, tracked, hit, cpuUs: (delta.user + delta.system) / 20000, insights: stats.totalInsights }))
}
JS
for run in 1 2 3 4 5 6 7; do
  window=(original window)
  registry=(window current)
  if (( run % 2 == 0 )); then window=(window original); registry=(current window); fi
  for mode in single mixed batch disabled; do
    for version in "${window[@]}"; do
      node --expose-gc "$scratch/run.mjs" "$version" "$mode"
    done
  done
  for fixture in '300 yes' '300 no' '50 yes'; do
    for version in "${registry[@]}"; do
      node --expose-gc "$scratch/run.mjs" "$version" single $fixture
    done
  done
done
```
