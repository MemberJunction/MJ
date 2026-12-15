# When does my message appear?

[Performance index](../index.md) · [MJ #7744](https://github.com/MemberJunction/MJ/pull/7744) · [40 browser samples](samples.csv) · 14 December 2026

**The new chat UI showed a pending message in 13 ms at the median, down from 787 ms.** A controlled test added 600 ms to every write. With the change, a sender can see what is being saved, recover from a rejection and tell when an agent is working. Median confirmation still took 764 ms.

## Inline delivery and the first Sage turn

[Read the live timing analysis](sage-trace.md) · [Download nine real turns](sage-timings.csv) · [Server follow-up and toast checks](server.md)

When the Explorer sidebar is collapsed, **New conversation** appears beside **Show conversations**. The compose button calls the same command as the sidebar. It opens an unsaved chat, keeps the sidebar closed and shows **New Conversation** immediately. The first send creates the conversation record. The generated title replaces the default in place. Hosts that do not listen for `NewConversationRequested` get no extra button.

In a Chromium test, we entered a draft, opened a fresh chat by mouse, returned to verify the draft and opened another by keyboard. Opening the chat caused zero conversation or detail writes. With the conversation creation request held, the first message was visible at the same vertical position as after automatic naming (151 px at 1400 px wide and 141 px at 390 px wide). Releasing the request produced one conversation, one detail write from the client and one Sage run. Text drafts are restored from the existing draft store when the composer remounts. The restore value stays fixed while typing so it cannot reset the caret.

The first 40 sends below measured the earlier delivery UI at commit `7781f8419a`. The current UI shows a normal transcript row with the local submission time from the first frame. A known responder appears just below it with *Getting ready…* in the same position as the live reply. Confirmation replaces the local time with the server timestamp. Uploads still show progress. A rejected write shows **Not sent**, **Retry** and **Edit**.

In a held-write Chromium check, the user text, Sage avatar and status line stayed at the same x/y coordinates as the live run started at 1400 and 390 CSS pixels. There was one detail write and one agent request. Across 939 sampled frames from the first local row onward, neither row disappeared from the DOM or appeared twice. The responsive sidebar briefly covered text during viewport resizes. A profile image can replace the fallback avatar when it loads. This was a layout check with an artificial hold, separate from the timing samples.

A human-only General post showed no agent preview and launched no run. In a second check, Chromium rejected the write and its retry before either reached the server. Edit restored the original draft. The Collaboration host at 390 px left the chat pane with zero usable height for both pending and saved rows. That host layout needs separate work.

The first new Sage chat on a cold SQL restore took 13.71 seconds to answer in one trace. In the revised client, the two waits between the three requests totaled 43 and 58 ms. SQL and discovery remain material costs. The busiest revised run still took 15.92 seconds to answer.

## What caused the silence

The composer cleared immediately. The shared message input resolved the branch, created a detail using the entity API, saved it and processed files before it notified the transcript. A brand-new conversation also needed a parent record and a timer before its first automatic send. In the initial local trace, the first message appeared after 3,185 ms in Explorer and 2,152 ms in an embedded space. The next sends took 682 ms and 673 ms respectively. These four exploratory observations had no added delay. They do not isolate cold engine initialization. The embedded write began immediately.

There was a second failure mode. A rejected pin count, polling startup or agent reconciliation could clear a successful read. A late initial page could move the cursor behind a local send. The original General conversation had 20 completed top-level rows and rendered on reopening in a clean session. The exact trigger of the original empty screen remains unconfirmed.

## Controlled comparison

Headless Chromium at 1440 × 920, a development Explorer host, the same isolated MJAPI and SQL Server database, and a shared General conversation with human-only turns. Each detail creation request waited 600 ms in the browser before forwarding. Four blocks ran in order, ten distinct messages per block, with a new browser session per block.

| Metric | Original UI | Updated UI |
| --- | ---: | ---: |
| Enter to first text frame, median | 787 ms | **13 ms** |
| Enter to first text frame, p95 | 1,693 ms | **16 ms** |
| First text frame, range | 712–4,072 ms | 9–16 ms |
| Enter to confirmed transcript frame, median | 787 ms | 764 ms |
| Enter to confirmed transcript frame, p95 | 1,693 ms | 931 ms |
| Post-send input-file lookups | 20 | **0** |
| Request body bytes for those lookups | 12,300 | **0** |
| Creates / distinct completed rows | 20 / 20 | 20 / 20 |
| Sampled frames with duplicate or disappearing text | 0 | 0 |

The baseline used the existing joined smoke host at `1a702377e1`. The candidate overlaid the changed conversation sources from `7781f8419a` on a separate copy of the same host. The PR branch starts at `0dad022c19`. The original component and store source files matched across both starting checkouts. The application fixture kept its original package exports alongside the new progress type. The package was compiled and tested on the PR branch. The UI fixture used the existing generated apps, an isolated Tasks emit with type checking disabled for an unrelated Kanban error, and Vite prebundle exclusions for luxon and rrule. Unrelated dashboard registry warnings were present.

The first baseline block ran under higher machine load. The second baseline block alone had a 763.5 ms median. The delay-independent conclusion is that pending text can render **before the server receives the write**. These small local samples do not establish an improvement in SQL latency, throughput, AI inference time, or total Explorer startup. Bytes count only the observed GraphQL request bodies, before compression. Timing uses the first animation frame where rendered text was detectable, a proxy for paint. Confirmation is the first frame with the saved row in the transcript. SQL independently verified the final rows.

## Six implementation and validation steps

| Step | Change | Evidence |
| --- | --- | --- |
| 1. Establish the baseline | Measure the same turn from Enter to visible and confirmed text. | [Per-send observations](samples.csv) separate both milestones. |
| 2. Acknowledge locally | Keep outgoing text and files outside the persisted transcript, keyed by attempt and scoped to the user, conversation and fork. Carry the first turn across parent creation. | With 2.1 s added to a detail write, Explorer showed text in 17 ms and Collaboration in 18 ms. Adding 650 ms to parent creation yielded a 15 ms first frame on a new chat. |
| 3. Preserve history | Merge by saved ID, preserve local paging cursors, isolate secondary failures and expose a failed initial read. | Five regressions failed before the fix. Rejecting the initial read and its fallback requests showed a retry control and zero empty-state messages. Retry reloaded the conversation. |
| 4. Reduce reads | Skip the file lookup at insertion and again on human-only completion. Hydrate uploads and agent media separately. | The intermediate browser trace still found a read after each send via finishWithoutAgentTurn. The final trace removed all 20. |
| 5. Recover and report | Distinguish uploading, routing, working and rejected sends. Keep failed files for edit or retry. Prevent a post-save routing error from resubmitting the user row. | Rejected a write before persistence, then retried with a second draft in place. One completed row and one input file were saved. Edit independently restored both text and file. A live Sage turn showed progress and answered correctly. A 390 px Chromium viewport exercised mobile layout. |
| 6. Shorten initialization | Start the engine and suggestion preparation concurrently. Remove the fixed 100 ms first-turn timer. Paint a scoped snapshot before secondary hydration and task reconciliation. | A deferred-catalog test proves engine configuration begins while suggestions are pending. DOM checks cover supplied host history, the filter and the scroll root. No global eager initialization was added. |

## Repeating the experiment

1. Use an isolated SQL Server clone and an Explorer host configured to use only that clone over HTTP and WebSocket. Use a test account and a General conversation configured to reply only to mentions. Run one original and one updated host. Do not send benchmarks to a shared production chat.
2. Open the same conversation in each block, in original → updated → updated → original order. Install a Playwright route on the test GraphQL endpoint. Delay only the `CreateMJConversationDetail` operation by 600 ms, then continue the original request. Record the count and request body byte length of input-direction single-detail `MJ: Conversation Detail Artifacts` reads after Enter. Omit request headers, text, cookies and response bodies from logs.
3. Enter ten unique, plain-text messages per block. Install a capturing Enter listener before each keypress. From that event, sample `performance.now()` in `requestAnimationFrame`. Look for the unique marker in a displayed `.send-feedback` or `mj-conversation-message-list`, excluding composer text. Stop 300 ms after the marker appears in the list. Record any gap after first appearance or any occurrence in both places. Wait for confirmation between turns.
4. Sort each build's 20 samples independently. Average the two middle samples for the median and use nearest rank 19 for p95. Confirm that the number of matching completed user rows and distinct markers equals the number of writes in each group. Retain only timing and count data.
5. Repeat with a new conversation, one uploaded file, a deliberate GraphQL rejection before a write, a rejected initial history read, a conversation switch, a fork and an agent turn. Check for duplicate writes, draft loss, premature empty state, agent cues on a human-only post and missing media. Existing T090 covers the basic user bubble path. The controlled tests supplement it.

## Scope and release checks

The shared UI lives in `@memberjunction/ng-conversations`. Include the updated `@memberjunction/ng-explorer-core` for the direct compose action in Explorer. No database migration, GraphQL schema change or cache policy change is required. Failed-send recovery state lives in the mounted chat area. Reloading the whole browser discards that local state. A lost response after an ambiguous server commit is outside the tested rejection case. Verify history before manually resending a message whose commit is uncertain.

The initial revision passed the package build, test type check, 3,642 tests in 270 files, source guards, standards, UI checks and patch changeset. See [the pull request](https://github.com/MemberJunction/MJ/pull/7744) for the revised package tests and repository-wide deterministic and live-model results. To roll back the UX change, deploy the preceding client package and rebuild the consuming host.
