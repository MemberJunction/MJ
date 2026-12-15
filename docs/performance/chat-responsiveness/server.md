# What changes on the server when a Sage message gets longer?

[Chat responsiveness](index.md) · [Original trace](sage-trace.md) · [Per-save timings](server-saves.csv) · [Controlled search timings](discovery-overlap.csv)

**SQL Server cached one permission-check plan for 19 message saves. The baseline cached ten.** Both builds saved and reloaded every message with its original text. Preparing a cold semantic index alongside the query embedding also removed 89–120 ms in two controlled cases.

These are measurements of specific operations. The first permission check still required compilation, and Sage still has a 1.5-second optional discovery budget. We have no end-to-end first-answer improvement to report from these experiments.

## Saving a message

When MJ checks whether a user may create a row, it projects the proposed fields into a SQL query. The existing cast gives the projected message the right type. The input parameter itself still had a different declared length for each short message. SQL Server could compile another plan for exactly the same permission rule.

For a mapped `NVARCHAR(MAX)` string, the provider now passes the declared SQL type through the existing typed parameter path when the driver supports it. This also applies to update checks that evaluate proposed values. SQL casts, NULL handling, bounded strings, binary data, PostgreSQL text and permission checks retain their existing behavior. This requires no migration or cache flush.

### Two fresh restores

| Measure | Baseline | Candidate |
| --- | ---: | ---: |
| Saved and reloaded with identical Unicode text | 19/19 | 19/19 |
| Cached plans for the detail create check | 10 | 1 |
| Plans flagged with a native security policy | 10/10 | 1/1 |
| Total compile CPU across those plans | 3,965 ms | 267 ms |
| First check, 54 UTF-16 code units | 267 ms | 284 ms |
| Median check for seven subsequent, previously unseen lengths | 469 ms | 5 ms |
| Median full save for those seven lengths | 554 ms | 51 ms |
| Median full save for eight repeated lengths | 105 ms | 43 ms |

The two tests ran sequentially on a busy shared development host, candidate first. The reduction in plans is the strongest result. The measured times include host contention, so use the raw data to budget a replication test on deployment hardware. The first complete save still took 3.03 seconds in the candidate. The separate [trace](sage-trace.md) identifies cold insert and trigger costs.

A second comparison ran baseline first, then candidate on the same database. The median full save at the seven subsequent new lengths was 238 ms and 69 ms respectively. For repeated lengths the baseline was faster, 43 ms versus 108 ms. Cache state and load differed. Neither run isolates the cost of row-level security itself, and neither establishes a general warm-path speedup.

### Reproduction

1. Use two isolated copies of the same More Cheese fixture and a regular demo account with permission to create conversations. Leave all policies on. The measured baseline used `5454891562`. The candidate used the same code path as `7764e64c19` before removing a redundant platform-name check. The final build also passed a 19-message round-trip on the used clone.
2. In a dedicated process call `BootstrapIntegrationServer` with the demo user's `ContextUserEmail`. Verify the selected identity and database before writing. Use `Provider.GetEntityObject` for `MJ: Conversations` and `MJ: Conversation Details`, set the user and parent IDs, and use `Save()` for every write. Set Role to User and HiddenToUser to false. Read each detail back with `Load()` and compare the exact string. Fail immediately on an unsuccessful return value.
3. Prefix each message with `Δ🧀` and a two-digit counter. Pad with x to the UTF-16 lengths in the CSV. Time the entire save and the nested `ExecuteSQL` call that evaluates the proposed detail. Store only timing, ordinal, parameter type, length and boolean outcomes. Exclude the independent verification read.
4. In the isolated database, group the permission statement's cached plans by plan handle with `sys.dm_exec_query_stats` and `sys.dm_exec_query_plan`. Check the plan database ID, execution count, `SecurityPolicyApplied` and `CompileCPU`. Separate the first compile, new parameter lengths and reused lengths. Do not reset shared caches.
5. Repeat in reverse order and compare under matched load. Keep the message body, runtime credentials, full SQL and plan XML out of reports.

## Finding a specialist

The semantic search for an entity document with a configured model needs a query vector and a permission-scoped index. The two reads now start together after the model is resolved. Ranking still goes through `QueryIndex` after both finish so invalidation and scope are respected. Discovery that expires while permissions are being checked exits before it launches search. This preserves the routing rules and does not preload a model on every server.

| Injected embedding and index delays | Serial median | Concurrent median | Time saved |
| --- | ---: | ---: | ---: |
| 890 ms and 87 ms | 981 ms | 893 ms | 89 ms |
| 656 ms and 121 ms | 782 ms | 662 ms | 120 ms |

The compiled semantic search and in-memory ranking code ran with controlled embedding and RunView delays. We alternated order over three repetitions per arm per case. Each of the 12 searches used one embedding and one index read, with the same top match. The table rounds each value independently. Run the semantic discovery tests in `GenericDatabaseProvider.test.ts` for the deterministic version, including an index slower than the embedding. Actual time saved depends on how often an index is cold. An embedding failure can leave a concurrently started index read to finish.

## One completion toast per reply

The live toast registry drops an entry when dismissal starts. A push or chat completion arriving late could recreate it during the exit animation or after auto-hide. Using just the conversation as the key also hid a different reply in that conversation.

The service now associates announcements with the persisted reply ID and keeps a short receipt through the 10-second push window. The deferred push can still be replaced before it appears. The notification list refresh and click target remain intact. Older senders without a reply ID use the conversation fallback.

A headless Chromium harness at 390 px loaded the compiled baseline and candidate notification services, with simulated push and chat events, a controlled clock and no network calls. All six cases passed on the candidate. This harness exercises the real toast DOM independently of the rest of Explorer.

| Scenario | Baseline DOM count | Candidate DOM count |
| --- | ---: | ---: |
| Client echo while server toast slides out | 2 | 1 |
| Late push after the client toast has closed | 1 | 0 |
| Two distinct replies in one conversation | 1 | 2 |
| Push then client, client then push, or push only | 1 each | 1 each |
