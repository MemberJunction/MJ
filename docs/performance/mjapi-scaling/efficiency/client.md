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
