[MJAPI scaling efficiency](index.md) / Shared tab reads

# CPU and data size on a warm RunViews hit

In a local Node replay, retrieving a cached 1,000-row view used **48% less CPU** and the decoded result took **35% fewer bytes** to serialize with V8. Both versions made one simulated backend call to populate the shared cache. This experiment measures client and worker code in one process. It excludes HTTP, browser rendering and retained heap size.

## What changed

[GraphQLDataProvider](../../../../packages/GraphQLDataProvider/src/graphQLDataProvider.ts) drops the encoded `RowsJSON` string after decoding the rows, preserves result metadata and skips unused field-list construction for generic batches. Each hit or waiting caller already receives an isolated copy from [SharedTabKernelClient](../../../../packages/GraphQLDataProvider/src/SharedTabKernelClient.ts). The provider now uses that copy directly.

The [kernel host](../../../../packages/GraphQLDataProvider/src/SharedTabKernelHost.ts) still snapshots every result stored in L1. On delivery, a native `MessagePort` copies the data as it posts the reply. [The protocol](../../../../packages/GraphQLDataProvider/src/SharedTabKernelProtocol.ts) keeps an explicit copy for custom ports, decorated senders and ports from another realm.

The provider acquires each eligible key once per batch and gives duplicate positions independent copies. It starts owned work immediately and batches retries that arrive together when a tab disconnects. The client registers for the second worker reply as soon as it learns another caller owns a request.

## Dense batches across a worker boundary

A tab already has the column names and a string of tuples. Repeating the property names on every row costs time when the browser copies a message. In `a49e381ab2`, a successful dense batch crosses the port in its compact form. Each tab still receives its own decoded objects.

| Fixture | Chrome elapsed, ms | Node CPU, ms | V8 serialized bytes | Faster Chrome pairs |
| --- | ---: | ---: | ---: | ---: |
| Mixed 100 × 10 | 0.167 → 0.093 | 0.209 → 0.106 | 19,906 → 12,290 | 11/11 |
| Mixed 1,000 × 36 | 3.55 → 1.80 | 4.88 → 2.83 | 648,111 → 364,021 | 11/11 |
| Numeric 1,000 × 36 | 2.90 → 1.10 | 3.74 → 1.39 | 444,377 → 187,602 | 11/11 |
| Unicode 1,000 × 36 | 3.65 → 1.75 | 4.67 → 2.18 | 763,907 → 623,603 | 11/11 |
| Half of cells omitted | 1.90 → 1.85 | 2.43 → 2.34 | 300,661 → 300,661 | 7/11 |
| Long text 200 × 20 | 0.65 → 0.45 | 0.63 → 0.61 | 637,599 → 603,509 | 10/11 |

These are medians of 11 alternating warm pairs with scripted GraphQL and a real native port. Chrome 159 used a separate dedicated worker. Node 24 ran both endpoints on one thread. The table excludes HTTP, rendering and signing in. V8 bytes measure serialization in Node. They do not measure JS heap, HTTP payload size or bytes copied by Chrome.

**Implementation and regression checks**

1. The owner runs the ordinary decoder before publishing. A malformed response must release waiters and permit a retry. Keep the owner's decoded value in a weak map local to that batch.
2. Use the versioned `rvs2` key for batches. Older tabs can continue using `rvs`. Verify that an invalidation reaches both formats and that the request scope, projection and entity list still participate.
3. Send one representation. Keep sparse, failed, ineligible and legacy replies decoded. Omission markers cost more to transfer than absent object properties. In a sparse prototype, sending the tuple string would have raised V8 size from 300,661 to 624,571 bytes.
4. Decode compact replies for each reader. Change a nested property and a total in one response and check that another tab, a duplicate in the same batch and a future warm hit all retain their original values. Preserve the client-side copy at the port boundary.
5. From the built checkout run `node "$p/client/worker-compare.cjs"`, where `p` points to the extracted kit. Also test text with many escapes and mixed string widths. A single non-Latin value among long ASCII fields can widen the whole tuple string. A separate stress probe found about twice the V8 bytes for that layout. Avoid extrapolating the mixed-row win to arbitrary text.

### When a smaller representation wins

The first version always chose tuples for dense data. Dense text with many escape characters can cost more than the original rows. In `a05e2a7d5a` a size check keeps decoded rows when the encoded text is likely to dominate. Rerun `node "$p/guard16/worker-compare.cjs"` for the expanded comparison. Here are the adverse fixtures, all 500 × 8. Sizes refer to Node's serialized messages.

| Text | Always compact, bytes | Selected, bytes | Selected format |
|---|---:|---:|---|
| Quoted values | 1,037,589 | 571,069 | Decoded |
| Control characters | 3,037,590 | 571,069 | Decoded |
| Mixed character widths | 1,074,999 | 572,083 | Decoded |

Chrome elapsed time was essentially flat on those three shapes. The two large dense cases still won all 11 pairs in Chrome. The mixed case took 3.30 → 1.75 ms and the numeric case took 2.90 → 1.00 ms. This is a heuristic. Different combinations of short keys, short numbers and wide strings can still send more bytes. The selected format must preserve decode validation and the owned result for every caller.

### Warm browser storage

For a repeated storage read, the worker can use the native send as the caller snapshot. Check both the wrapped sender and the underlying method on every send. A decorated port, non-native implementation or a payload that cannot be cloned by the platform still needs the defensive copy. Never expose the cached object to an arbitrary sender.

| Warm fixture | Eager copy, ms | Native snapshot, ms | Pairs won |
|---|---:|---:|---:|
| One 100 × 10 value | 0.152 | 0.088 | 7/7 |
| One 1,000 × 36 value | 3.530 | 1.779 | 7/7 |
| Two 500 × 36 values | 3.545 | 1.762 | 7/7 |

Run `node "$p/guard16/storage.mjs"`. These are Node thread CPU medians with a real channel and an in-memory backing store. The replay mutates a nested object and a Date on the receiving side and checks another read. The measured path excludes physical IndexedDB access and page rendering.

## IndexedDB and ten readers

**Medium complexity, high impact on large shared values.** A worker used to compare sampled hashes on every write and retain a signature after eviction. A 128-byte value changed at offset 1 from 0 to 42. Chrome reported 42 in worker RAM and 0 in IndexedDB before the fix. Both locations now contain 42. This is a storage correctness issue even on an otherwise fast device.

| Chrome 159, 1,000 rows × 36 columns | Earlier, ms | Updated, ms | Reduction | Matched storage work |
|---|---:|---:|---:|---|
| Identical write | 13.60 | 3.97 | 71% | No physical writes |
| Changed write | 14.63 | 4.13 | 72% | One physical write per call |
| Cold read | 5.13 | 2.50 | 51% | One physical read per call |
| Ten concurrent cold readers | 24.70 | 9.60 | 61% | One physical read and nine waiters |

Every row won nine of nine alternating pairs. These are elapsed medians for a dedicated worker with ten native port clients on a local Chrome profile. The test uses real IndexedDB. Four changing eviction writes per cold repeat ran outside the timer on both sides. It checks the backing data and mutates an independent reader. It excludes rendering, application navigation and mobile hardware. A separate Node replay measured 11.34 → 6.97 → 5.30 ms of thread CPU for a changed value across the original implementation, the new host with an extra caller copy, and the final implementation.

**Review checklist**

1. Snapshot at the native send in both directions. Keep the final receiving tab's isolation copy for view results and preserve custom, decorated and proxy fallbacks. A worker cannot treat an arbitrary transport as a native port.
2. Reuse only an exact, ordered, confirmed resident write. Compare dates, signed zero, array holes and nested data. Cycles, aliased objects and special containers take the write path. Eviction also retires duplicate detection. Identical writes refresh the entry's recency.
3. Serialize writes and removals for one physical key. Clear only after prior mutations of the affected range and order later mutations behind the clear. The default IndexedDB store also contains custom categories. Clearing that store must invalidate those entries. Existing on-disk key rules remain unchanged.
4. Publish only after commit. A failed built-in write retains the ordinary best-effort behavior without admitting the failed value. Custom providers must report failures. An explicit worker mutation error cannot be replayed outside its queue. Losing the worker transport still permits fallback.
5. Track one read promise per physical key. Recheck the promise identity before admitting or detaching a slot. A late read can finish for its original caller without replacing a newer write. Copy a sharing provider's result once per key, even for keys that initially alias one object.
6. Repeat both `browser18` scripts in the kit against `183da6c40c`, then exercise older and newer tabs and quota limits in a staging browser profile. Revert the kernel and provider changes together if snapshots diverge.

## Checked refreshes and request bytes

**Medium complexity. High impact on dense shared responses.** A separate transport handles batches that ask whether client values are current. Previously, it expanded every stale columnar result before sending it to the shared worker. In `c1a78b99e6` the owner decodes once, keeps its own validated result for the call and sends the compact tuples. A warm tab or waiter expands its own isolated copy. The versioned `rvcc2` key separates older clients. Sparse, heavily escaped and mixed-width text keep the existing size guard. Differential updates, current values and errors keep their original shape.

| Chrome 159 fixture | Cold, ms before → after | Warm, ms before → after |
| --- | ---: | ---: |
| 1 port, mixed 1,000 × 36 | 1.5 → 1.0 | 4.8 → 0.9 |
| 10 ports, mixed 1,000 × 36 | **23.8 → 9.4** | **22.7 → 9.1** |
| 10 ports, numeric 1,000 × 36 | 20.6 → 6.0 | 19.9 → 6.2 |

All nine pairs improved in each cell. One cold caller already has its decoded result, which helps explain the more expensive warm trip before the change. The separate Node loopback CPU comparison for ten simultaneous cold mixed readers was 33.55 → 14.41 ms. One V8-serialized message was 627,569 → 349,757 bytes. This measures a scripted GraphQL source, a real worker and one renderer with ten ports. No HTTP, paint, process isolation across windows or mobile-device timing is included.

**Low complexity. Medium impact on short requests.** Static batch documents are prepared once. The checked query also stops requesting unused entity IDs and primary key indices on both tuple levels. The ordinary query still requests these fields. The actual GraphQL requester sent the following UTF-8 POST body sizes to a loopback HTTP receiver.

| Views | Ordinary | With aggregates | Checked |
| ---: | ---: | ---: | ---: |
| 1 | 749 → 474 | 1,042 → 604 | **1,705 → 774** |
| 5 | 1,545 → 1,270 | 2,066 → 1,628 | **3,169 → 2,238** |
| 52 | 10,940 → 10,665 | 14,140 → 13,702 | **20,413 → 19,482** |

Identical operation names, variables and parsed selections apart from the two deliberate omissions. With one checked view, removing only redundant whitespace yielded 840 bytes. A GraphQL minifier could reach 756 bytes with both omissions. The selected static form avoids adding a runtime parser for the final 18 bytes. Headers and responses are excluded.

### What a reviewer should repeat

1. Run the two `cc22` probes in the [kit](MJAPI-implementation-evidence.zip). Confirm one fetch per fresh key and no backend request for a worker hit, with current, sparse and escape-heavy controls. The old and new arms use identical inputs and differ at the point of publication.
2. With two tabs, modify the owner's nested results and aggregates. Waiters, duplicates and later readers must be unchanged. Change the field-permission key and verify the new caller cannot use the original slot.
3. Exercise explicit local opt-outs and excluded data sources. Three scripted cases returned old values before the fix. No corresponding request may acquire a worker slot. This affects the tab cache only. Existing server bypass flags retain their own meaning.
4. Return mixed current, differential and stale rows out of order. Reassemble by server subset index before restoring caller positions. Reject missing, duplicate and out-of-range indices before publishing. A parse error must fail waiters as well as the owner, and the next request must retry. The legacy tuple parser still accepts some parseable but malformed structures.

## Earlier pilot results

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

## Search results on the wire

The panel reads ID, name, description and creation time. Artifacts also use type. A single search shares its conversation visibility lookup, including parallel consumers, and retains a separate task ownership filter. Failed and overlapping searches never share that promise. Total counts are unused.

| Matching rows | Fields | Brotli response bytes | Raw bytes | Median client decode time |
| --- | ---: | ---: | ---: | ---: |
| 39 conversations | 52 → 4 | 3,801 → 2,362 | 26,220 → 6,635 | 0.143 → 0.028 ms |
| 25 tasks | 48 → 4 | 5,089 → 1,365 | 65,136 → 5,166 | 0.140 → 0.015 ms |
| 7 artifacts | 17 → 5 | 747 → 544 | 2,766 → 1,120 | 0.017 → 0.011 ms |

The search probe used real local MJAPI, rotated full entity, projected and projected with no total, and checked identical ordered display values. It issued 216 timed requests across four entity groups and two filters. Collections had no matches and grew from 235 to 238 bytes uncompressed. For conversations, projection alone produced 2,357 bytes. Where the extra five bytes come from depends on encoding and result metadata. No additional checkout was observed on the measured result paths. These partial pages cannot establish a counting gain. This privileged fixture excludes the actual visibility lookup, task ownership, layout and end-to-end interaction latency. Recheck with restricted users, one filled page and concurrent searches.

## Consumers of generated schemas

| Browser module example | Previous gzip bytes | Deferred, no annotation | Deferred and tree-shaken |
| --- | ---: | ---: | ---: |
| MJUserSchema | 380,380 | 380,504 | **15,496** |
| User, conversation and run | 380,405 | 380,529 | **24,167** |
| All 537 exports | 384,379 | 384,509 | 384,509 |

The generated factory has no registration side effects. Its call is marked pure for bundlers. No such assumption is applied to entity classes or modules. This isolates the `core-entities/schemas` entry point. Savings depend on importing a subset and enabling tree shaking. No Explorer main-bundle or mobile start time is inferred.

1. Use `z27/browser.cjs` in the kit with a separate compiled baseline. esbuild 0.28.2 bundles ESM for the browser, minifies, measures gzip and executes the result. Check 1, 3 and 537 exports respectively.
2. Confirm that removing the pure annotation loses the benefit for one and three exports. Test field identity, malformed input and ordinary object-schema methods.
3. Run the single-export Rollup 4.57.1 check with Zod 3.25.76, 4.3.6 and 4.6.7. Rollup reported an internal cycle in each Zod 4 build and two internal annotation warnings in 4.6.7. No missing export is acceptable. A prototype that referenced the optional namespace export `z.late` produced such a warning on Zod 4 and was discarded.

## Reusing the window read on chat completion

At `2262db0387` a completion for a visible message loads the final message, validates its conversation, and refreshes the window once. The existing code refreshed the entire window again to discover delegated messages. The new merge takes the latest local snapshot after attachments and handoff data arrive, preserving local placeholders and any replies added in the meantime. The final message's successful load also supplies its conversation membership. A failed or mismatching load retains the separate detail lookup.

| Scenario | Window refreshes before | Observed by the focused component tests |
| --- | ---: | ---: |
| Already visible, normal completion | 2 | 1 |
| First read fails | 2 | 2, including peripheral processing on success |
| Completion arrives before its message | Up to 5 including discovery | 2, one discovery and one artifact pass |
| The discovered message is outside the window | 1 followed by reconciliation | Same reconciliation |
| Both reads fail | Could replace a completed reply with a stale row | Completed local reply survives |

Each artifact pass processes the entire window, including preceding task steps. A failed assignment can still retry using a preceding AI message. The server creates the delegated row before publishing completion. The client checks both conversation and fork generations at the asynchronous boundaries. It retains the replay entry on a switch. There is no shared promise across unrelated completions.

Three assertions failed on the old implementation. The final 16 focused tests passed, along with the full 3,609-test conversation package, its type checks and its build. These are deterministic component checks of call counts and state using a controlled store. A window refresh may page through more than one database result. There is no inference that one fewer call halves render time or network bytes.

## Dense result memory in Chrome

**Low complexity, high memory impact for wide views.** At `59ae36cbc6` the decoder makes a field layout once and spreads it into independent, mutable records. Chrome previously used considerably more memory as rows got wider. The experiment ran the previous and new TypeScript sources compiled with esbuild in three offline Chrome 159 launches. Each launch measured 13 pairs in alternate orders, forced collection before and after retaining a decoded response, and verified all output using JSON. These numbers cover decoding and live JS heap, separate from the network and painting.

| 1,000 records | Median decode before → after | Live result bytes before → after | Reduction |
| --- | ---: | ---: | ---: |
| 20 fields | 0.38 → 0.33 ms | 863,916 → 542,676 | 37% |
| 35 fields | 0.75 → 0.70 ms | 1,593,516 → 949,104 | 40% |
| 81 fields | 2.05 → 1.80 ms | 3,332,716 → 2,102,816 | 37% |
| 150 fields | 4.40 → 3.30 ms | 6,409,516 → 3,923,024 | 39% |

1. Map fields once, then use ordinary assignment below 20 columns or ten rows. The wide-row pilot lost time at one and five rows. The first measured heap saving was at 20 columns. Revisit the thresholds with engine upgrades.
2. Skip the common shape for inherited names or invalid keys. Keep the last assigned value and the original property position when a custom mapper gives two keys the same name.
3. Only spread the shape on a complete tuple without the omission marker. Short, long, malformed and sparse tuples follow the general decoder even after a dense row. Never create an omitted field with value `undefined`. Preserve null, zero and empty strings.
4. Compare the pilot alternatives. Using `Object.fromEntries` on every row reduced memory but took 2.75 ms at 81 fields, up from 1.95 ms. Spreading an already built record cost 1.95 ms. Reusing a shape took 1.75 ms. The compiled implementation won 35/39 pairs at 81 columns. Sparse results had no consistent speed or memory gain.
5. Keep a native browser run in the matrix. This measures a Chrome engine on a Mac. Phone browsers and installed desktop clients need their own timing and heap data.

## Attachment tiles without the document body

**Low complexity. High impact for inline files, small absolute savings for file references.** A chat window reads the input links, their versions, then the parent artifacts. The old code materialized three sets of full entities to display a tile. An inline attachment can place its entire data URL in `Content`. Opening the artifact uses the pair of identifiers, so the first display can omit that body.

| Synthetic version | Raw bytes before → after | Brotli bytes before → after | Encoding and compression CPU, µs |
| --- | ---: | ---: | ---: |
| Stored file reference | 715 → 360 | 393 → 250 | 24 → 22 |
| 16 KiB of repetitive text | 17,096 → 359 | 407 → 249 | 39 → 17 |
| 256 KiB of inline binary | 350,262 → 359 | 263,328 → 251 | 1,546 → 31 |
| 768 KiB of inline binary | 1,049,310 → 359 | 789,034 → 251 | 4,711 → 28 |

The isolated integration fixture had 16 tiny versions and no input links at inspection. These estimates come from synthetic, deterministic bodies through MJ's compiled inline storage and columnar encoder, a single-item GraphQL envelope and Brotli quality 4. Eleven alternating pairs per cell. Each decode matched the tile projection. File content, configuration and private fields stay out of the tile request. The numbers exclude link and parent traffic, transport, cache hits and viewer open time. Production savings depend on how many messages have inline content.

1. In `ConversationAttachmentService.LoadAttachmentsForMessages` capture the provider and use it for all dependent reads. Keep the Input filter. Use simple records with the link ID, detail ID and version ID.
2. Deduplicate version identifiers for the query only. Fetch `ID`, `ArtifactID`, `ContentMode`, `MimeType`, `FileName`, `Name` and `ContentSizeBytes`. Preserve all links and their order. Normalize lookup keys and return the actual identifiers to the viewer.
3. Fetch `ID` and `Type` from the parent. The joined display field matched the type catalog on all 22 local parents. This avoids setting up a separate type engine. A missing parent or restricted type leaves the badge absent. A missing version contributes no tile.
4. Exercise more than one message, two links to one version, a workspace provider, mixed-case identifiers, absent files and absent parents. Confirm the viewer receives the same ID pair. For deployment, inspect a real input tile in the browser network panel, then open it to verify the lazy content read. Revert the service independently if the label or viewer target changes.

## Explorer grid memory and selection

**Low complexity. High impact on wide grids and large selections.** The network decoder and grid own different records. After the decoder improvement, the grid still created every display field individually, including fields with no data. Chrome used more storage for that record layout. The new grid shares the layout across a page while keeping the records themselves independent.

| Input | Retained bytes before → after | Build time, ms | Faster timings |
| --- | ---: | ---: | ---: |
| 100 × 8 | 19,212 → 19,164 | 0.012 → 0.012 | 19/39 |
| 100 × 35 | 94,252 → 34,664 | 0.063 → 0.050 | 36/39 |
| 1,000 × 81 | 1,694,080 → 466,620 | 1.40 → 1.20 | 35/39 |
| Same, 900 selected and 180 edited | 1,694,104 → 466,540 | 4.30 → 1.30 | 39/39 |
| 1,000 × 150 | 3,230,080 → 745,980 | 2.60 → 2.30 | 36/39 |
| 10,000 × 81 | 17,010,916 → 4,695,612 | 14.30 → 12.90 | 39/39 |

The Chrome pilot compared the existing builder, a shared layout alone, selection indexes alone, then both. At 1,000 × 81 with 900 selections, times were 4.5, 4.2, 1.5 and 1.3 ms. Layout accounted for nearly all the memory gain. The compiled comparison above used three independent launches and 13 alternating timings per case. Retained bytes are median incremental heap after forced collection, including row state and excluding source rows. Eight fields had values. The fixture replaces key construction, name lookup, conditional bounds and change detection with fixed work. No rendering was measured.

### What happens when selection changes

A separate trial called the selection handlers on 5,000 rows. The old path searched arrays while comparing selections and marking each row. Each per-row event also copied one or two complete selection arrays, even with no listeners. Median milliseconds across three launches are shown below. Each final arm won 39/39 paired timings in these cases.

| Selection | Original | Indexed membership | Also avoid unused event copies |
| --- | ---: | ---: | ---: |
| Select all, no row listeners | 19.8 | 2.3 | 0.3 |
| Deselect one, no row listeners | 22.0 | 0.3 | 0.3 |
| Deselect one, row listeners | 20.3 | 0.2 | 0.3 |
| Clear, no row listeners | 3.7 | 3.7 | 0.2 |
| Select all, row listeners | 9.4 | 2.9 | 2.8 |

The last two columns differ slightly when observed. Listeners still get their own snapshots, so bulk selection with observers retains the copying cost. The harness uses the real constructor code with output doubles and records event order and sizes. It excludes subscriber work and repaint. Single-row selection remained near the browser timer resolution.

1. Use the same builder for ordinary and infinite pages. Build a page-local template with `__pk` followed by all fields. Clone it for each row and write values in metadata order. Preserve undefined own properties. Fewer than 25 rows, fewer than 19 fields and inherited property names keep ordinary assignments. The pilot found overhead for one or five rows and negligible time benefit at ten.
2. Rebuild selection and edit membership for each synchronous pass. Never persist an index across mutable inputs. Keep original keys, row offsets, live editing state and alternating classes.
3. Diff selections with sets, filtering the original arrays for deterministic ordering. Inspect each output again before constructing the next event. Synchronous listeners can subscribe to later events. Always emit the final selection.
4. Run `live-grid-updates.test.ts`, the row-identity suite and the entire entity viewer package. Verify independent edits, missing keys, duplicate pending changes, same-array input updates and listener snapshots. Use `grid36` in the evidence archive to repeat the measurements. Revert the grid change independently of the wire decoder if field order, selection or live patching differs.

### Copying rows, totals and the closed editor

**Low complexity. Medium impact on large selections.** A second grid pass measured 5,000 generated rows in the compiled TSV-copy handler in Node 24. Measurements include primary key construction and TSV generation. They exclude writing to the operating system clipboard.

| Rows selected | Earlier CPU, ms | Revised CPU, ms | Faster pairs |
| --- | ---: | ---: | ---: |
| All 5,000 in reverse order | 14.105 | 0.906 | 13/13 |
| Every third row | 8.202 | 0.527 | 13/13 |
| One | 0.192 | 0.187 | 8/13 |
| None, copy the entire view | 0.448 | 0.445 | 9/13 |

A set for one selected key cost 0.241 ms against 0.193 ms in the pilot. The final version compares a singleton directly, indexes larger lists and filters records in display order. Empty selection keeps the whole-view path. Duplicate keys still copy one displayed record.

The same probe measured four footer summaries at 0.231 ms for two passes and 0.116 ms for one. Calculate them once per template check, retaining no stale result across checks. A closed bulk editor needlessly gathered all selected records on every check, about 0.097 ms here. Keep it mounted to preserve edit state and only supply the rows while open. DOM tests check closed, open and reopened bindings, footer calculation, summary operations, duplicate selection and TSV ordering. The time saved per check is small. Repeat frequency will determine the visible effect.

## Kanban during interaction · `9c788931cf` and `c2d12b17cd`

A 2,000-card selection took 23.4 ms to check in a warm Chrome tab. That one check exceeded a 60 Hz frame interval before layout or paint. Rebuilding a case-insensitive selection index once per checked render cut the check to 1.2 ms. Across swimlanes, the next cost was scanning every card for every cell. The board now groups cards once, counts hidden lanes and keeps the input order within each visible cell. Flat columns still use the original filters. A normal click skips building a traversal order. Shift selection with an anchor still follows visible lanes and columns.

### Default card template

| Warm Angular check | Prior ms | Selection index only ms | Both ms | Both faster |
| --- | ---: | ---: | ---: | ---: |
| 2,000 cards, all selected | 23.4 | 1.2 | 1.2 | 39/39 |
| 500 of 1,000 selected, 10 lanes × 8 columns | 5.23 | 1.0 | 0.53 | 39/39 |
| 2,000 cards, 24 lanes × 12 columns, none selected | 2.6 | 2.5 | 1.0 | 39/39 |
| 500 cards, 12 lanes × 8 columns, none selected | 0.51 | 0.51 | 0.25 | 39/39 |
| 100 of 500 selected, flat | 0.70 | 0.20 | 0.21 | 39/39 |
| One of 500, flat | 0.175 | 0.175 | 0.188 | 9/39 |
| None of 60, flat | 0.020 | 0.020 | 0.022 | 7/39 |

Treat the last two as small regressions. The extra maps live for a checked render and its bindings, with one entry per distinct selected ID and one reference per grouped card. No long-lived invalidation contract is imposed on input arrays. The public selection method remains a unary callback. Tests cover sparse slots, empty lane keys, case-sensitive grouping, trimmed IDs, missing columns, collapsed lanes and changing cards and IDs in place.

### Projected Explorer controls and summary formatting

An automatically chosen group field used to trigger repeated field ranking in the projected card template. With 500 cards and 41 fields, the initial check triggered 1,004 calls to the synthetic denied-read lookup in that exercise. The shared read-only binding triggered one. Action-time edit checks stay separate. Numeric and currency formatters now last one projection rebuild across column, lane and cell summaries.

| Chrome scenario | Prior ms | New ms | Faster |
| --- | ---: | ---: | ---: |
| Automatic grouping, 60 cards | 1.80 | 0.050 | 39/39 |
| Automatic grouping, 500 cards | 14.20 | 0.200 | 39/39 |
| Denied edit, 500 cards | 13.70 | 0.133 | 39/39 |
| Explicit group, 500 cards | 0.167 | 0.150 | 25/39 |
| Dragging disabled, 500 cards | 0.133 | 0.133 | 18/39 |
| 324 compact header values | 2.70 | 0.092 | 39/39 |
| 324 currency header values | 3.80 | 0.113 | 39/39 |

Each table reports medians of 13 paired rounds across three fresh offline Chrome launches. The first uses full Angular compiler output for the reusable board. The second mounts a minimal host with Explorer's projected card template, a prebuilt eligibility cache, production ranking methods and the compiled board. Its summary rows time just the mapping of 12 columns, 24 lanes and their 288 cells. The summaries-off control fell below timing resolution. Slow paths use one iteration per sample and fast paths up to 24 for the second table. The browser checks rendered IDs, labels or selection before reporting. No scroll, layout, paint, network or complete Explorer time is claimed. The two tables overlap and cannot be added. Package builds, type checks, 30 board and 727 entity-viewer tests passed.
