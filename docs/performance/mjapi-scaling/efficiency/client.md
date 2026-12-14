[MJAPI scaling efficiency](index.md) / Shared tab reads

# CPU and data size on a warm RunViews hit

In a local Node replay, retrieving a cached 1,000-row view used **48% less CPU** and the decoded result took **35% fewer bytes** to serialize with V8. Both versions made one simulated backend call to populate the shared cache. This experiment measures client and worker code in one process. It excludes HTTP, browser rendering and retained heap size.

## What changed

[GraphQLDataProvider](../../../../packages/GraphQLDataProvider/src/graphQLDataProvider.ts) drops the encoded `RowsJSON` string after decoding the rows, preserves result metadata and skips unused field-list construction for generic batches. Each hit or waiting caller already receives an isolated copy from [SharedTabKernelClient](../../../../packages/GraphQLDataProvider/src/SharedTabKernelClient.ts). The provider now uses that copy directly.

The [kernel host](../../../../packages/GraphQLDataProvider/src/SharedTabKernelHost.ts) still snapshots every result stored in L1. On delivery, a native `MessagePort` copies the data as it posts the reply. [The protocol](../../../../packages/GraphQLDataProvider/src/SharedTabKernelProtocol.ts) keeps an explicit copy for custom ports, decorated senders and ports from another realm.

The provider acquires each eligible key once per batch and gives duplicate positions independent copies. It starts owned work immediately and batches retries that arrive together when a tab disconnects. The client registers for the second worker reply as soon as it learns another caller owns a request.

## Pilot results

| Synthetic rows × columns | CPU ms/read before | CPU ms/read after | V8 bytes before | V8 bytes after |
| --- | ---: | ---: | ---: | ---: |
| 100 × 10 | 0.327 | 0.168 | 25,914 | 16,748 |
| 1,000 × 36 | 6.704 | 3.501 | 843,319 | 549,979 |

The pilot runs the real `InternalRunViews` path, kernel client and host over a native Node `MessageChannel`. It supplies fixture metadata and a scripted GraphQL response. Each variant warms up for one window. The table shows medians of seven timed windows, alternating which version ran first. Each window contains 24 small or three wide reads. CPU fell in every pair. The percentage above compares the two medians. The script verifies matching decoded rows and metadata and checks that warm reads never call the backend.

## Native port check

A second replay isolates the host change by using the same kernel client and decoded fixture in both versions. The figures below are included in the overall optimization above and should not be added to it. Each cell shows median CPU milliseconds per warm read across seven paired windows.

| Runtime | 100 × 10 before | After | 1,000 × 36 before | After |
| --- | ---: | ---: | ---: | ---: |
| Node 24.14.0 | 0.207 | 0.143 | 4.790 | 3.217 |
| Chrome 159.0.8154.58 | 0.137 | 0.096 | 3.655 | 2.366 |

Each window contains 80 small or five wide reads. Node reports process CPU time. Headless Chrome reports renderer thread time through the DevTools Protocol. Both use native message channels with the client and host in the same realm. A separate SharedWorker process could have different scheduling costs. The replay checks nested mutations, two waiting peers, failover, errors and explicit copy counts. A warm reply needed one explicit clone on native ports and two on custom, decorated and cross-realm ports.

## Why the client keeps its copy

Two listeners on the same native `MessagePort` can retain the same reply object. A third replay bypassed `CloneKernelValue(ack.Data)` in memory for both L1 hits and coalesced replies. In Node and Chrome, a second listener could then change the caller's rows and aggregate values **after the read resolved**. Repeated reads of one wait slot also shared mutable data. The host cache and sibling tabs stayed intact, including when a stale reply arrived during a fresh request.

The 1,000 × 36 median fell from 3.437 to 1.665 ms in Node and from 2.468 to 1.267 ms in Chrome. We kept the copy because a native port alone cannot guarantee exclusive access to the received payload. These experimental savings are excluded from the shipped results.

## Reproduce

Use Node 24.14.0 from the repository root with the workspace dependencies built. Adjust the paths to the extracted evidence directory. The first two scripts compare a Git baseline with the working tree. The third compares two in-memory variants of a single revision. In its `checks.isolation` output, each pair lists the current client followed by the bypass experiment. A true flag indicates a shared object or a leaked mutation. The last two scripts use Playwright with installed Chrome or the executable specified by `CHROME_PATH`. The matching `.jsonl` files contain the recorded samples.

```sh
node /path/to/pilot-final.cjs 291006cbcc9d3008a1091685272f95241a7a40c2
node /path/to/native-final.cjs 291006cbcc9d3008a1091685272f95241a7a40c2
node /path/to/client-isolation.cjs c01f03e59720f10811529f26a10304b90adf1089
cd packages/GraphQLDataProvider
pnpm exec vitest run src/__tests__/graphQLDataProvider.runView.wire.test.ts src/__tests__/sharedTabKernel.test.ts
```

## Catalog startup and snapshot compatibility

**Decision.** Keep one provider-owned graph on a fresh metadata load. Previously, the provider assembled typed entities, passed them through a second constructor and touched every field in the process. Now the default assembly attaches the fresh entities and applications directly. A custom entity post-processor still receives defensive reconstruction. Reading from storage still creates a new graph.

| Synthetic GraphQL catalog | Fields accessed | Before, ms | After, ms | CPU saved | Pairs faster |
| --- | ---: | ---: | ---: | ---: | ---: |
| 80 entities × 24 fields | 20% | 47.103 | 35.595 | 24.4% | 7/7 |
| 80 × 24 | 100% | 47.450 | 42.971 | 9.4% | 6/7 |
| 160 × 30 | 20% | 114.106 | 87.999 | 22.9% | 6/7 |
| 160 × 30 | 100% | 115.052 | 104.508 | 9.2% | 6/7 |

These are medians of thread CPU in Node 24 against `b7a2890ebe`. The fixture parses a scripted GraphQL response, copies the dataset, builds the metadata, saves a snapshot to a structured-clone store and reads the indicated share of fields. All seven pairs alternate order. The trial excludes real network, IndexedDB, rendering and device startup. These are the final numbers after the ownership and default-value fixes.

A separate five-pair, forced-GC run held the writer, store and 80 × 24 catalog live. The extra JS heap was 7,551,376 → 6,900,504 bytes with partial access (−8.6%), and 7,419,272 → 7,210,880 with all fields accessed (−2.8%). Median CPU for a cold save and an independent warm restore together fell 85.312 → 55.301 ms. The warm step alone went 12.616 → 11.710 ms. GC and timing conditions differ from the table above.

### Tests to keep with it

1. Save an untouched entity, a partly used graph and a fully used graph. Load each with both the previous and candidate readers. All 12 combinations restored the expected metadata in structured, JSON and rewritten snapshots. The old writer could incorrectly memoize both search and inactive-field flags as false on the live object. The candidate lost neither flag.
2. Edit the returned snapshot and the source dataset separately. Deferred names, values and role permissions must remain isolated. Create a second provider from a custom hook. The original field must still belong to the original provider. Live copies retain value IDs and sequence, while stored snapshots keep the compact value representation.
3. Compare 14 SQL default shapes × two persistence formats × two access orders. All 56 cases passed, including the literal string `'NULL'` versus the SQL value `NULL`. The parser's original result must survive multiple saves and restores.
4. Repeat both timing experiments from the [implementation kit](MJAPI-implementation-evidence.zip) after a change to metadata hydration, permission projection or serialization. Prefer reverting the assembly shortcut independently of the snapshot correctness fixes if a new provider depends on a different lifecycle.

## Create Agent in a browser

The compiled Angular picker ran under headless Chrome 159 at 1,360 × 900, 768 × 900 and 390 × 844. Each run reached page two, found and linked prompt and action 1,205, cleared both on provider change, and exercised the 821-item local path. There were six fixture calls and zero browser errors per width. The harness substitutes provider data and unrelated child components. This confirms the real component and bindings under those widths. Full Explorer navigation, physical devices and the paid Docker UI suite have separate validation requirements.
