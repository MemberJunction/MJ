[MJAPI scaling efficiency](index.md) / Advisory telemetry

# CPU cost of advisory telemetry

For a repeated 100-row cache hit, the median paired reduction in CPU spent recording and analyzing the telemetry event was **68.7%**. This isolates the MJCore component. The experiment did not execute a GraphQL request, read the cache, or measure browser rendering. The study's target of a 10% CPU reduction for a complete cached read still needs an end-to-end comparison.

## What changed

[TelemetryManager](../../../../packages/MJCore/src/generic/telemetryManager.ts) now checks the existing suppression window before doing expensive work on repeated insights. For a same-entity suggestion, it checks for three distinct fingerprints before collecting the full event list. Repeated calls with a single fingerprint no longer allocate an array of matches and a set on every call. The sequence rule still checks completion times, calling sites and event order whenever a finding can be emitted.

A bounded index of per-entity fingerprint counts was faster in an exploratory run. It could miss a real finding when a caller edited a previously recorded event's parameters. The chosen implementation reads the existing 1,000-completion window directly. It keeps no index between events. Exempt entries still occupy slots. Plugins receive the original eager snapshot, which also provides a reference implementation for comparison. Telemetry settings, redaction, listeners and reset behavior are unchanged.

## Measurements

Apple M5 Max, macOS arm64, Node 24.14.0. Each cell in the middle columns is the median process CPU time in microseconds for one `StartEvent` and `EndEvent` pair. Each percentage is the median of seven paired percentage reductions, with process order reversed on alternate rounds. The two statistics need not give the same ratio. Each process warmed up for 12,000 events and timed 20,000 more with the default 10,000-event history full.

| Synthetic input | Before, µs | After, µs | Paired reduction | Range | Insights per process |
| --- | ---: | ---: | ---: | ---: | ---: |
| Same server-side single view | 71.66 | 21.70 | 68.7% | 66.1–72.3% | 2 |
| Two entities with four filters each | 74.32 | 12.21 | 83.7% | 81.2–84.6% | 5 |
| One-view batch used by the client | 15.35 | 11.33 | 25.1% | 18.4–31.6% | 1 |
| Single view with analysis off, recording on | 10.33 | 10.21 | 1.6% | −4.9–13.1% | 0 |

The control varied in both directions. Neither version runs the analysis code when analysis is disabled. The mixed trace repeatedly qualifies for both suggestions, so the early suppression check avoids more work there. These short, high-repetition traces favor suppression. A workload with infrequent calls, fresh entities or a custom analyzer may benefit less.

## Verify

Run the [window regression tests](../../../../packages/MJCore/src/__tests__/telemetry.analyzerWindow.test.ts) with `cd packages/MJCore && pnpm exec vitest run src/__tests__/telemetry src/__tests__/providerBase.batchTelemetry`. They compare complete ordered findings, events, lifecycle notifications and patterns with the eager path, including trim, expiry, re-enabling, mutations and redaction.

For the CPU comparison use a checkout with MJCore and its dependencies built. Run this Bash block from the repository root on Node 24. It loads the baseline and candidate TypeScript in separate processes with the same dependencies. The Node loader replaces only the telemetry module in memory. Suppression windows should outlast each process's workload. The assertions flag an unexpected insight count or retained event count.

```bash
set -eu
scratch=$(mktemp -d)
source_file=packages/MJCore/src/generic/telemetryManager.ts
git show "291006cbcc9d3008a1091685272f95241a7a40c2:$source_file" > "$scratch/before.ts"
cat > "$scratch/run.mjs" <<'JS'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

const [file, mode] = process.argv.slice(2)
const core = pathToFileURL(process.cwd() + '/packages/MJCore/dist/index.js')
const ts = createRequire(core)('typescript')
const compilerOptions = { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, useDefineForClassFields: false }
const source = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions }).outputText
registerHooks({
  load(url, context, next) {
    return url === new URL('generic/telemetryManager.js', core).href
      ? { format: 'module', source, shortCircuit: true } : next(url, context)
  }
})
const { TelemetryManager } = await import(core.href)
const tm = TelemetryManager.Instance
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
assert.equal(stats.totalInsights, { single: 2, mixed: 5, batch: 1, disabled: 0 }[mode])
tm.Reset()
assert.equal(tm.GetStats().totalEvents, 0)
console.log(file, mode, (delta.user + delta.system) / 20000)
JS
for run in 1 2 3 4 5 6 7; do
  files=("$scratch/before.ts" "$source_file")
  if (( run % 2 == 0 )); then files=("$source_file" "$scratch/before.ts"); fi
  for mode in single mixed batch disabled; do
    for file in "${files[@]}"; do
      node --expose-gc "$scratch/run.mjs" "$file" "$mode"
    done
  done
done
```
