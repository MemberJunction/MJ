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

## Reproduce

Use Node 24.14.0 from the repository root with the workspace dependencies built. Adjust the paths to the extracted evidence directory. Both scripts load baseline source from Git and compare it to the working tree. The second uses Playwright with installed Chrome or the executable specified by `CHROME_PATH`. The matching `.jsonl` files contain the recorded samples.

```sh
node /path/to/pilot-final.cjs 291006cbcc9d3008a1091685272f95241a7a40c2
node /path/to/native-final.cjs 291006cbcc9d3008a1091685272f95241a7a40c2
cd packages/GraphQLDataProvider
pnpm exec vitest run src/__tests__/graphQLDataProvider.runView.wire.test.ts src/__tests__/sharedTabKernel.test.ts
```
