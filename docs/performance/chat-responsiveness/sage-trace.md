# What delayed Sage’s first answer?

[Chat responsiveness](index.md) · [Nine live turns](sage-timings.csv)

In one new Explorer chat it took **10.73 seconds to publish the first server progress event and 13.71 seconds to display the answer**. The next answer took 2.50 seconds. The deferred AI warm-up finished before the first send. Agent engine initialization inside that run took 3 ms.

## Where the wait went

This is the second fresh SQL Server restore, C3. The clock starts on Enter in a loaded Explorer. The browser and MJAPI ran on the same machine. Times below round the browser and process clocks separately.

| Interval | Elapsed | What happened |
| --- | ---: | --- |
| Enter → new conversation created | 647 ms | The creation request spent 624 ms inside SQL calls. |
| Conversation created → detail request | 1,151 ms | The client waited for the initial transcript, branches and pin count while other reads overlapped. |
| User detail request → saved | 2,987 ms | 13 SQL calls occupied 2,967 ms. Pool acquisition was 23 ms of that. The insert alone took 1,545 ms. |
| Detail saved → agent request | 365 ms | The manager looked up configuration presets in the conversation, including 311 ms waiting on a history query. |
| Agent request → acknowledgment | 2,917 ms | SQL occupied 2,865 ms, including the history read and creating the agent reply. Pool acquisition took 47 ms. |
| Acknowledgment → first server progress | ~2,660 ms | Discovery took about 1,504 ms, including a local embedding at 890 ms. |
| First server progress → answer visible | ~2,980 ms | The first streaming publication came about 0.5 s after progress. The rest includes model work, transport and rendering. |

The browser rendered a local pending message 11 ms after pressing Enter. The committed user row appeared at 4.80 s and the local agent placeholder at 5.15 s. Neither indicates when the model started. The automatic conversation title ran concurrently and is excluded from the sequential totals.

## Is row-level security responsible?

**It is a strong lead for the database work. The incremental cost is still unknown.** SQL Server reported active policies on the conversation, detail, artifact link, agent run and prompt run tables. Query Store marked most expensive compilations in the measured window as applying a security policy.

For C5, the interval runs from Enter until the first server stream publication. Grouping by SQL Server's `SecurityPolicyApplied` flag gives the following observations.

| Statements in Query Store | Policy flagged | Flagged compile ms | Other compile ms | Flagged share |
| --- | ---: | ---: | ---: | ---: |
| Selected procedures and triggers | 39 of 53 | 4,836 | 180 | **96.4%** |
| Ad hoc, including concurrent reads | 27 of 29 | 8,889 | 60 | 99.3% |
| Other objects | 17 of 40 | 633 | 2,159 | 22.7% |
| All captured | 83 of 122 | 14,358 | 2,399 | 85.7% |

Those percentages describe whole statements. Each also includes joins, views, indexes and other business logic. Query Store used AUTO capture and the latest compile time per captured query. Its window includes simultaneous work, nested triggers and some unrelated activity. These durations cannot be summed into end-to-end latency. Policies stayed enabled and permissions stayed unchanged. There is no matched historical run from before RLS here. The [existing warmed-pool benchmark](../../../guides/NATIVE_RLS_GUIDE.md) exercises a different workload.

Cold compilation matters. In C3 the detail creation procedure took 1,545 ms for the first user message and 576 ms for the first reply, followed by 74 and 33 ms. Latest statement compilations within the procedure, sequence trigger and ownership trigger summed to 334, 492 and 220 ms respectively. A 486 ms parent lookup corresponded to a 448 ms compilation. With a newly restarted MJAPI and an already used database in C2, the first detail request took 167 ms. These are observations on a shared development machine. SQL cache state, elapsed time since restore, concurrent workload and model latency all vary.

## What changed in this revision

- The user row uses normal transcript styling and a local timestamp through conversation creation and upload. The saved row supplies the authoritative timestamp. When local routing identifies an eligible responder, its icon and italic *Getting ready…* appear in the live reply layout. Ambiguous and human-directed messages stay neutral. The real reply replaces the preview by parent detail ID.
- A one-use handoff seeds an empty transcript only for a matching, locally created, unlinked global chat. Normal reads remain for other users, cached conversations, reopened threads, forks and embedded host routing. Branches, pin counts, task restoration and history no longer block this new chat.
- The first unmentioned, top-level manager turn can skip the prior preset lookup only when the saved sequence is 1. An empty client window alone is insufficient. Reruns and follow-ups retain normal routing. Local composer draft writes no longer invalidate agent metadata.

| New chat, elapsed between browser requests | C1 fresh | C2 restarted API | C3 fresh | C4 revised UI | C5 revised UI, fresh |
| --- | ---: | ---: | ---: | ---: | ---: |
| Conversation response → user detail request | 115 ms | 214 ms | 1,151 ms | **15 ms** | **22 ms** |
| Detail response → agent launch request | 244 ms | 94 ms | 365 ms | **28 ms** | **36 ms** |
| Answer visible after Enter | 8.82 s | 3.30 s | 13.71 s | 5.21 s | 15.92 s |

C5 experienced heavy host contention, with a one-minute load average around 75–78. The revised UI skipped the two reads on the critical path. These samples do not show a repeatable end-to-end speedup. In C5 SQL occupied 4,251 ms of the user detail request and 4,128 ms of the launch request. The next detail saved in 290 ms. Its valid preset lookup took 1,072 ms.

## How to reproduce and what to try next

1. Restore an isolated SQL Server copy of the More Cheese fixture. Leave security policies and the normal user unchanged. Start a dedicated full MJAPI with the demo apps. Record startup completion, AIEngine.Config and deferred AIEngine.HandleStartup with monotonic timestamps. C1–C3 completed the deferred hook in 8–12 ms. It prepares indexes and does not compile conversation queries or perform per-message model discovery.
2. In the CSV, all browser times are relative to Enter. The two server columns are relative to the agent request reaching MJAPI. Use a fresh browser profile in headless Chromium. In Explorer Chat create a new Sage conversation, ask for 16 + 27 as a number, then 27 + 38. Use real models and no artificial delays. Separate Enter, each GraphQL operation start and response, first visible pending text, confirmed row, agent placeholder and the frame containing a completed answer.
3. Correlate the three GraphQL writes with the server process. Track pool acquisition and the union of overlapping SQL execution intervals within each request. Record initialization, discovery, first agent model request, progress publication and first stream publication separately. Exclude the parallel title prompt from the agent model timing. Retain timings and operation labels only.
4. Repeat with a new MJAPI process on the used database, then a fresh database. Do not flush a shared server’s caches. Compare the same SQL query shapes and count recompilations, CPU, logical reads and elapsed time. Use repeated, alternating runs under comparable CPU load. Make the next comparison on the same release fixture before drawing production conclusions.
5. Start with repeated reads of the parent conversation in `MJConversationDetailEntityServer`, the channel driver, and the history path in `RunAIAgentResolver`. Measure the effect of sharing identical reads within one operation only when principal, provider, fields and transaction match. Keep caller authorization independent. Compare parameterized plan reuse, then profile the sequence and ownership triggers. Verify identical visibility and write outcomes before shipping a change.

The browser fixture used the joined demo workspace at `1a702377e1` with the PR chat library. Relevant startup, AI engine, agent resolver and runner outputs matched the PR checkout. The workspaces differ elsewhere, including the SQL provider and prompt log identity. These traces diagnose one development setup. No SQL, access policy or server configuration change is included in the PR.
