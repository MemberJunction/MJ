# Canon factory run: punch list for the sponsor

Kept by the reviewer. On 2026-12-01 the sponsor asked the run to continue through every wave without waiting for him, and to review this list at the end. Each item says what was decided or found, and what he may want changed. Decisions are also in the change log of `canon-factory-run.md`. The pull request is [MJ 7002](https://github.com/MemberJunction/MJ/pull/7002).

## A. Decisions made under delegation, for confirmation

| # | Decision | Where | Change it if |
|---|---|---|---|
| A1 | The prompt for a section holds only what every reader of that section's source may read, names and synonyms of existing concepts included. | Wave 1b, finding 82 | You want richer prompts and accept the leak risk. |
| A2 | An unknown model cost is never counted as zero; the run stops after that call. | Finding 86 | You prefer an estimate from token counts. |
| A3 | When the model returns a concept that already exists, edges are written and no new concept row; a different wording is not stored. | Finding 108 | You want alternative definitions kept for review. |
| A4 | Grounding targets get their own Canon entity documents on Canon's index; the host's search documents are untouched. | Slice 6.1 | — |
| A5 | A "same" match under a different name carries the proposed synonym on the proposed edge until slice 4.2's ledger. | Slice 6.1 | — |
| A6 | `Get Graph Context` keeps matching by words until slice 4.3; vector resolution of a question's terms is built there. | Finding 130 | You want it in wave 1b. |
| A7 | D69's request is owned by a dedicated, disabled agent record, `Canon Reviewer`; slice 5.2 gives it behaviour. | D69 | You prefer an existing agent. |
| A8 | The judge of D49 reads the whole document; the person is shown a passage with every part of the item, or the section it was extracted from. | Findings 173, 177 | — |
| A9 | A rejected concept is never offered, a match of any kind to it writes nothing, it is not proposed again from the same content, and only a person reopens it. | D68 | — |
| A10 | The audio test clip is regenerated with Kokoro and documented; the clip made with a Mac voice is removed from the tree, and history is not rewritten. | Finding 190 | You want the history rewritten before merge. |
| A11 | The reviewer releases each wave when it is clean (your instruction of 2026-12-01). | — | — |
| A12 | The first D72 prompt listed cue words for Policy and Process (`invariant`, `guard`, `pipeline`, `cascade` and others) that are the head nouns of gold items. The reviewer had them removed and both tiers run again, at about $36, so the reported figures are not fitted to the gold set. | Finding 214 | You accept the fitted wording. |
| A13 | A wave is released when its code is clean even if recall is below target; the miss is listed in section B. | Your instruction of 2026-12-01 | You want recall to hold wave 2. |
| A14 | The entity-index work of [MJ 6932](https://github.com/MemberJunction/MJ/pull/6932) is folded into wave 2 ([MJ 7106](https://github.com/MemberJunction/MJ/pull/7106)), in wave 2's single migration. MJ 6932 itself is untouched; you close it after wave 2 merges. | Slice 2.4 | You want MJ 6932 merged by itself first. |
| A15 | A source marked authoritative for a concept with no usable tier on the mark ranks at the source's default tier, or unranked if it has none. The concept's own tier is not used. | Finding 242 | You want the concept's tier to count. |
| A16 | Effective dates are exact instants, inclusive at both ends. No date means now; a date with no time means that whole UTC day. A concept whose last day is the 31st has to be stored as ending at the end of the 31st. | Findings 247, 248 | You want calendar days, which means changing the column type. |
| A17 | Deleting a graph removes its `MJ: Graph Links` rows by a database cascade. The link deletions leave no Record Changes history. This is in wave 2's migration and is permanent once it merges. | Finding 265, review 6 of wave 2 | You want links removed in code with history kept; say so before wave 2 merges. |
| A18 | The weighted path search orders by tier, then meaning, then physical cost, then hops; five paths at most; a search that stops at the 200-node limit reports it. | Findings 271 to 276 | — |
| A19 | Your naming rule for CodeGen indexes applies to what CodeGen creates from now on. Indexes that already exist on hosts are not renamed. | Finding 270 | You want existing indexes renamed, which is a schema change on every host. |
| A20 | In wave 2 the Developer and Integration roles read all graph links unfiltered; per-graph read rules for every role come in wave 3. | Review 7 | You want links filtered for those roles before wave 3. |
| A21 | A link may only point at a record its writer can read, including records a node access policy hides or shows redacted. | Findings 294, 336 | You want writers to link records they cannot see. |
| A22 | A path never reaches a Deprecated or Disabled entity; a concept that describes one can still be crossed. | Finding 323 | You want such concepts skipped too, which needs a lookup per concept. |
| A23 | On a hidden endpoint an edge keeps no attributes unless its provider declares the key safe; no provider declares any today. | Finding 340 | You want some attribute shown on edges to hidden records. |
| A24 | An agent or skill is hidden when the reader cannot read any field its access decision uses. | Finding 341 | You want a different default when field security hides those fields. |
| A25 | The delegated document permissions engine is the source `ResolveVisibility` uses for artifacts; that engine does not call `ResolveVisibility`. Slice 3.1 is reworded to say so. | Finding 355 | You want the artifact engine itself routed through `ResolveVisibility`. |
| A26 | An explicit `None` for a user on a graph beats every grant, the all-graphs `Graph: Approve Edges` included. Only Owner is exempt. | Findings 362, 373 | You want the all-graphs grant to win over a direct `None`. |
| A27 | Graphs MJ shipped before wave 3 keep the access they had (UI Read; Developer and Integration Use). A graph created from now on grants nothing to anyone except Approve to its creator. | Finding 363 | You want different defaults for shipped or new graphs. |
| A28 | For wave 3, the tests that cannot be traded away are 1 to 6 and 10. Tests 7, 8, 9, 11 and 12 are due in waves 4 and 5. Slice 3.3 is reworded. | Second review of wave 3 | You expected all twelve in wave 3. |
| A29 | Only a person with Approve on the graph, or Owner, may turn on `PublishNonHumanApprovals`. An agent run or a transaction variable may not. A caller with an API key counts as a person. | Finding 380 | You want it Owner-only, or want API-key callers refused. |
| A30 | Wave 3 was merged only after CI was green on its final head, at your request for the edge build. Later waves go back to merging on a clean review without waiting, unless you say otherwise. | Your instruction, 2026-12-01 | You want every wave to wait for green CI. |
| A31 | Every update and delete of an existing graph needs Approve on it, or Owner. After this release a Developer who is not Owner cannot rename, edit or delete a graph until granted Approve. | Finding 393 | That breaks a workflow you rely on. |
| A32 | A redacted concept is left out of a result when it was matched on its text, and any filter, sort, search string or saved view on a concept read drops redacted rows, except an exact ID or graph ID lookup. Readers with partial access therefore see fewer rows in filtered lists than in unfiltered ones. | Findings 391, 392 | You prefer redacted rows to stay in filtered lists. |
| A33 | A search scope's legacy `ScopeConfig.graphNames` applies only while the scope has never had a governed graph row. The first governed row writes a persisted marker and the legacy names stop applying for good, also after the rows are deleted. | Findings 408, 432, 447, 473 | You want legacy names to come back when the governed rows are removed. |
| A34 | Every settlement decision on a proposal needs Approve on the target graph (or Owner). A review request can be answered only by an Approve holder, and never by the proposer. | Findings 412 to 417, 449, 450 | You want proposers with Approve to settle their own proposals. |
| A35 | Approving a concept approves its `SourcedFrom` edges. Retracting evidence removes Proposed evidence and Proposed concepts left with no source. | Findings 418 to 420 | You want sources approved one by one. |
| A36 | The user a pipeline or agent run acts for needs Use on the target graph. There is no bypass. | Findings 426, 489 | You want system runs to write or read any graph. |
| A37 | From wave 4 on, a wave merges when its review is clean and CI on the final head is green, with the pass line of each check a fix was for read in the log. | The finding 427 miss | You prefer speed over waiting for CI. |
| A38 | A proposal whose concept was deleted or retracted stays visible to its proposer and to Approve holders, with the concept fields blanked. | Findings 465, 478 | You want such proposals hidden. |
| A39 | For a caller who is not exempt, a saved query over Record Changes must return each row's `ID`. The rows are re-read by ID as the caller, every surviving row is rebuilt from the re-read (not only checked), and aggregates are refused. Two shipped diagnostic queries are refused for non-Owners as a result. | Findings 442, 469, review 6 | You have non-owner reports that count change history. |
| A40 | An agent instance's own instructions are visible only to its owner, with the context resolver flag on or off. | Wave 4 reviews 6 to 8 | You want instance instructions readable by others when the resolver is off. |
| A41 | A Canon governance request can be deleted only once it is in a terminal status, and only by the system user or an Owner. | Wave 4 reviews 8 to 10 | You want stewards to delete open requests. |
| A42 | A standalone governance request can be withdrawn by the person who raised it, an Approve holder on its graph, an Owner or the system user. Never by the person it is assigned to. Audit requests raised before this rule cannot be withdrawn by their raiser. | Wave 4 reviews 9 to 11 | You want assignees to be able to withdraw. |
| A43 | No proposal may target a Deprecated or Rejected concept. | Wave 4 review 11 | You want proposals to revive such concepts. |

Earlier choices from the first night (the gold-label list as applied, D60 targets in configuration, the run gate records then compares, the judge from a different vendor, SG5 as a labelled replay, a metadata push counts as seeded content) are in the plan's change log under 2026-11-29 and 2026-11-30.

## B. Results that miss a target

| # | Result | Target | Status |
|---|---|---|---|
| B1 | Strong tier recall before the prompt and scorer changes: concepts 0.48, edges 0.33. Draft tier the same or slightly better. | 0.70 and 0.50 (D50, holds the final merge) | See B4 and B5. |
| B2 | Vector matching (slice 6.1) merged nine duplicate concepts and did not change recall. | No target; reported | — |
| B3 | Judged precision 82 of 100 (concepts 47 of 50, edges 35 of 50), not yet checked by a person. | 0.80, reported only | Needs a person to answer the audit request (C2). |

| B4 | Scorer change (D73), stored predictions re-scored: concepts 23/46 (0.50) on both tiers, edges unchanged. The whole gain is one gold item from the arrow rule; the plural rule added no match. | 0.70 and 0.50 | Missed. |
| B5 | First D72 prompt (before finding 214): strong tier concepts 25/46 (0.54), edges 11/24 (0.46). Draft tier, 5-run mean: concepts fell from 0.548 to 0.452, edges rose from 0.30 to about 0.40. Judged precision 82/100 (concepts 46/50, edges 36/50). These figures used the fitted cue words and are being re-run. | 0.70 and 0.50 | Missed; final figures follow the re-run. |
| B6 | Final figures for wave 1b, on the prompt with the fitted words removed: strong tier concepts 25/46 (0.54), edges 11/24 (0.46). Draft tier, 5-run mean: concepts 0.452 (0.548 before the prompt change), edges 0.342 (0.300 before). Judged precision 81/100, not yet checked by a person. | 0.70 and 0.50; recall holds the final merge | Missed. Your choice at the end: waive or lower the target, or more prompt work at about $28 and two hours per strong-tier run. |
| B7 | Answer evaluation at full size (slice 4.4, third run, 60 questions on two graphs): Canon-on accuracy 0.7675, Canon-on wins 33/60 (55%), losses 1/60 (1.7%); Canon off 0.29. `MJ Canon` document-only questions 15/15; the test graph's document-only questions 0.63. | 0.85; wins 80%; losses 10% (D50, hold the final merge) | Accuracy and wins missed, losses met. Yours at the end of the run. |
| B8 | The content pipeline found 0 of the 2 contradictions planted in the invented documents. | No target; slice 5.6 must find both | Open. |
| B9 | Model spend on slice 4.4 about $6.67 (measured $3.65, plus about $3.02 estimated for aborted ingests). | $6 ceiling approved by the reviewer | Over, disclosed afterwards. |

## C. Things only you can do or decide

| # | Item |
|---|---|
| C1 | Merge. The pull request stays a draft; nothing is merged or marked ready by the run. A squash merge keeps the removed audio clip out of `next`. |
| C2 | Answer the human audit request for the judged sample (D69), or name who does. |
| C3 | Whether to pull a thin review queue forward. Today the Explorer can approve one concept at a time in the graph view; it cannot reject, merge, list proposed items, or show the source passage. The plan has these in slices 5.4, 6.2 and 7.1. |
| C4 | Gold labels whose concept type is in doubt (for example a "pipeline" labelled Policy, a "strategy" labelled Process). The builder is to list them. |
| C5 | MJ documents that still say PostgreSQL 14+; D71 makes 16 the floor. Not changed in this run. |
| C6 | A final adversarial pass by Carbon, as you planned. |
| C7 | Confirm the reading of D75: "metadata-optional" means the `metadata-optional/` directory, pushed only on request. |
| C8 | Whether `f1c1334c8` (the finding 427 fix) is cherry-picked to the edge release branch; it is not in `v6.3.0-edge.3`. |
| C9 | Approval to correct the descriptions of the merged [MJ 7106](https://github.com/MemberJunction/MJ/pull/7106) and [MJ 7115](https://github.com/MemberJunction/MJ/pull/7115). |
| C10 | Whether the builder looks into `PB18` after wave 4: it fails intermittently on `next` at about twice its baseline, which may be a real slowdown and not runner speed. |

## D. Known gaps and follow-ups outside this run

| # | Item |
|---|---|
| D1 | Content source set-up: a fixed list of six storage providers, the provider's first account only, no folder browser. |
| D2 | Scheduling exists but is not in the Knowledge Hub navigation; no graph-step numbers (concepts proposed, graph spend) of their own. |
| D3 | `packages/AI/Vectors/MemoryServer` `NativeVectorBackend.test.ts` failed twice in CI on this branch and passes on `next`; the branch does not touch that package. Looks flaky. |
| D4 | The PostgreSQL translation of `JSON_VALUE` and `ISJSON` is new for every caller of filters on PostgreSQL, not only Canon. |
| D5 | If Canon extraction is ever run as a step of an agent run the author owns, that author can read those prompt runs (the `UI` row filter allows a user their own agent runs' prompt steps). |
| D6 | Open from before this list: an issue for employee interviews as a content source; `ForgetVisitor` archiving notes with no canonical check; the reviewer's readings of D51, D52 and D53; the demonstration videos. |

- PostgreSQL: `vwEntities` omits `EnableFieldLevelSecurity`, so field-level security is not enforced on PostgreSQL in any release from 6.1, including `6.3.0-edge.3` (finding 310). Outside Canon. With its owner as the plan-only [MJ 7154](https://github.com/MemberJunction/MJ/pull/7154) (assigned to Jordan Fanapour, reviewer `rkihm-BC`). The Canon branch carries a test-only workaround that the fix removes.
- Carried from wave 4 to wave 5: listed under wave 5 in the plan (556, the rest of 562 and 571, 576, long resolver functions, the unrecorded 2,000-character cut, pre-A42 audit requests, the two diagnostic queries).
- CodeQL reports 3 polynomial-regex alerts in `packages/AI/CorePlus/src/agent-configuration-narrowing.ts` on every Canon pull request; the file is not in any Canon diff. They did not hold the wave 4 merge.
- Carried from wave 2 to wave 3: Record Changes for graph links (298), Supersedes and PreferredOver pre-load (319), browser result fields for node limit and unavailable endpoint (320), cache invalidation after commit (334), keyset paging for stored edges (347), and small items 313, 343, 346.

- Carried from wave 3 to wave 4: a graph created in a transaction group gets no creator grant (382); permission reads cached per request (385); concept reads above 5,000 rows (386); legacy approvals with no approval mode count as a person's (387); audit writes inside a transaction (388); `IsRedacted` across audience readers (395); redacted concept hits on the vector and external-index lanes (396); change rows of graph edges (397); three silent `catch` blocks (398).
- Release note owed for the build that carries wave 3 (399): Developers need Approve to rename, edit or delete an existing graph; shipped graphs keep UI Read and Developer and Integration Use; a new graph grants only Approve to its creator.
- The performance gate `PB18` (agent framework overhead) failed on `next` after the wave 3 merge and on an unrelated test-only pull request before it, and passed on wave 3's own head. It looks like runner speed, not Canon; someone should look at its baseline.

### CI failures on the wave 2 branch that are not Canon's

- The Zoom bridge unit tests fail on every push since the lockfile changed: `@zoom/rtms` has no usable entry point on the runner. They pass on `next`. Probably a fresh install does not set up the package's native binary. Belongs to the owner of the Zoom realtime bridge.
- The realtime widget's tests all pass, then the run fails on unhandled errors from the test runner at shutdown. Seen once.
- `NativeVectorBackend.test.ts` in `packages/AI/Vectors/MemoryServer` is flaky (three failures on the wave 1b branch).

## E. Corrections to the reviewer's own work

| # | What |
|---|---|
| E1 | Finding 181 said any UI user can read every prompt run. Wrong: since v5.30 the `UI` grant has an own-runs row filter. The finding was withdrawn; the option built for it (`OmitPromptAndResultInRunLog`) is being removed (finding 184). |
| E3 | Finding 502 said the builder's explanation of an `Object.create` call did not match the code. It did; the finding was withdrawn in review 7. |
| E4 | The A39 fix the reviewer prescribed in review 5 left a hole (a spoofed ID with a graph payload); tightened in review 6. |
| E5 | The thirteenth review of wave 4 called a head clean that failed one of the wave's own unit tests (finding 575). The reviewer had relied on targeted test runs; CI caught it before the merge. |
| E6 | The reviewer told the sponsor that merging `next` would clear a failing version test (it was broken on `next`), that all unit shards had passed (they had not started), and that `PB18` was only runner speed (it may be a real slowdown). Each was corrected the same day. |
| E2 | Wording in findings 84, 155 and 173 led the builder to fixes that had to be redone (near-duplicate "proposed definition" rows; a lost JSON guard; a judge given one section). |
