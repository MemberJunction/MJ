# Canon: post-merge follow-ups

**Status:** plan only. No code in this PR.
**Source:** the audit of Canon on `next` at `3a924cf504` (2026-12-05), recorded as items C18 to C20 in
[`plans/complete/canon/canon-punch-list.md`](complete/canon/canon-punch-list.md). The small fixes
from that audit merged in [MJ 7253](https://github.com/MemberJunction/MJ/pull/7253). This plan covers
the rest.

## Why

Waves 6 to 8 merged with several capabilities built as library code that nothing calls, a few
rulings met only on paper, and two merge-holding quality targets missed without a written waiver.
The guide now says so ("Known Limits As Shipped"). This plan closes those gaps or records the
decision not to.

## How this run works

- One PR per slice below, into `next`, in the order given. A slice that adds a migration ships its
  PostgreSQL twin and a regenerated CodeGen tail. Metadata is JSON only.
- The builder implements. The reviewer comments on each PR with numbered findings. The builder
  answers each finding in the next push.
- A slice is done when its "Done when" list is met **and** both integration suites pass on SQL
  Server and PostgreSQL. A claim in a push note is not evidence; quote the gate's own pass line.
- No Live Model exceptions (sponsor ruling, 6 Dec, replacing the earlier exception ruling the same
  day): every slice runs both suites on both databases with the working vendor keys, and every
  failing bundle is fixed and rerun until it passes. A failure that is not the slice's own is fixed
  in its own PR into `next` first. A missing key, LM Studio not running, or a timeout is something
  to fix in the environment and rerun, not a reason to skip; no budget is raised to get green.
- Vendor rulings (sponsor, 6 Dec 20:14 CT, recorded on this PR): no Anthropic API key is used in
  Live Model runs or local tests; live calls go through Gemini and the other configured non-Anthropic
  vendors. A live test hard-coded to Anthropic (IT131 NTLL3 and any other) is moved to Gemini in its
  own PR into `next`, with every assertion kept. IT114 AVE2 runs against the installed local LM
  Studio model `google/gemma-4-12b`. Q1 to Q7 are confirmed as recommended below.
- The standing rules of the Canon run still apply: no threshold or budget is raised to get green,
  every cap is a recorded setting and hitting it is reported, model calls go through the managed
  prompt runner, server code acts as the calling user, nothing autonomous ships switched on.
- If a "Done when" cannot be met, say so and stop. Do not redefine it.
- Sponsor rulings, 7 Dec:
  - **IT202 and IT223 are the one named exception to "no budget is raised".** Each gets a 600,000 ms
    (10 minute) bundle budget, recorded as that bundle's own setting and not as a change to
    `IntegrationTestDriver`'s 300,000 ms default. The two bundles run in parallel with each other.
    The Draft tier is acceptable for both. If the Strong tier finishes inside 10 minutes, run Strong;
    otherwise run Draft and say which tier ran. No other budget changes.
  - **IT202 on Draft gates on its own recall floors.** Strong measured over 600,000 ms, so IT202 runs
    Draft. A Draft run asserts against separate named settings (for example
    `canon.eval.draftTargetConceptRecall` and `canon.eval.draftTargetEdgeRecall`), set just below
    what Draft measures (about 0.40 concept and 0.30 edge), with the measured values recorded in the
    setting descriptions. The D50 Strong targets (`canon.eval.target*`) are unchanged and still gate
    any Strong run. Draft never runs log-only.
  - **Graph-permission equivalence ([MJ PR 7286](https://github.com/MemberJunction/MJ/pull/7286)) is
    approved.** When the only row filter in play is the Canon graph filter (`UI: Accessible Graphs` or
    `Graph: Accessible Edges`), Canon code may apply the identical graph `Read` rule itself instead of
    re-running the filter. The W3A5 parity check must keep proving the two give the same answer for
    every principal type. Docs, comments, test names and PR text call this "graph-permission
    equivalence", never a "shortcut", "bypass" or "skip".
  - **The PostgreSQL known-failures allowlist is out of scope for slices.** A slice must add no new
    PostgreSQL failure, and the gate already enforces that. The existing entries in
    `.github/integration-known-failures/postgresql.json` are cleared in one pass at the end, in
    slice 11.

## Decisions needed from the sponsor before the slice that depends on them

| # | Question | Blocks | Reviewer's recommendation |
|---|---|---|---|
| Q1 | The two merge-holding D50 misses (extraction recall 0.54 / 0.46 against 0.70 / 0.50; answer accuracy 0.77 and wins 55% against 0.85 and 80%): waive in writing, or reopen? | Slice 7 | Waive for this release with the numbers stated, and re-measure after slices 2 and 3. |
| Q2 | `canon.autonomy.*` (seven settings no code reads): remove, or make the code read them? | Slice 1 | Remove. The runtime keys already exist; two names for one switch is how the mismatch happened. |
| Q3 | May a taxonomy import set a concept's authority tier from the file? | Slice 5 | No. The tier comes from the content source or the approver (D61). |
| Q4 | Does a taxonomy import need the D61 backing (a second person or a document)? Today it needs none. | Slice 5 | Record the exception in D61 as it stands: a person still approves and the result is capped at Provisional. |
| Q5 | Where does the contradiction sweep keep a "no contradiction" verdict (finding 1215), and what is the default spend ceiling at the strong tier? | Slice 6 | A table keyed by graph, pair and the two concept fingerprints. Keep $2 as the default and report coverage; raising it is the operator's choice. |
| Q6 | Does a dreaming cycle "stop at its cap" mean it may overshoot by one call? | Slice 2 | Yes, and say so in the setting's description; the check runs before each call. |
| Q7 | Who is notified of a metric breach when the named user or role cannot read the graph? | Slice 4 | Nobody. A recipient without graph Read is skipped and the skip is recorded on the event. |

## Slices

### Slice 1. Settings that do what they say

Problem: the guide and seeded metadata point operators at switches that do nothing, and several
settings the code reads are not seeded.

- Apply Q2.
- Seed every Canon setting the code reads, with its default and a description that says what it
  does, who may change it, and what happens at the limit: `canon.action.governingPoliciesEnabled`,
  `canon.learning.dreamingEnabled`, `canon.learning.maxDreamCycleCostUSD`,
  `canon.learning.harnessRefinerEnabled`, `canon.contextResolver.enabled`,
  `canon.randomHoldout.enabled`, `canon.randomHoldout.rate`, `canon.retrospective.enabled`,
  `canon.contextResolver.includeSynonymsInPrompt`.
- Move hard-coded limits into settings and report when one is hit: dreaming `MaxRows: 40`
  (`CanonDreamingCycleService.ts`), four memory tool calls per turn (`MemoryToolManager`),
  `MAX_DIRECT_DBSCAN_CONCEPTS = 1000` and the 5% shared-token skip
  (`CanonNearDuplicateConceptFinder.ts`).

Done when:
- A test walks every key in `CanonContextConfig` and fails if a key has no seeded row, and fails if
  a seeded `canon.*` row is read by no code.
- The guide's switch table lists only keys that test accepts.
- Each moved limit has a unit test showing the run reports that it stopped at the limit.

### Slice 2. Wave 6 learning: reachable, costed, and through the prompt runner

Problem: `CanonConceptProfileBuilder`, `CanonUsageMeasuresProposer`, `CanonDreamingCycleService`
and `CanonHarnessRefinerService` have no caller outside tests. Their model calls are callbacks the
caller supplies, so no prompt run is recorded and cost is whatever the callback reports. The harness
refiner has no cost tracking or cap. Nothing checks that the reviewing model differs from the
proposing one (D33).

- Give each of the four an action with metadata, and a scheduled job that ships `Disabled`.
- Replace the callbacks with managed prompts run through `AIPromptRunner`. Cost and model come from
  the prompt runs, computed in one function per service.
- Harness refiner: a recorded cost cap, checked before each call, with the stop reported.
- Enforce D33 where a judge or reviewer model is chosen: refuse the run when it equals the proposer.
- Usage proposer: confirm whether creating a `Proposed` edge needs more than graph Read, and enforce
  what the rule is. Decide whether usage should be read from `MJ: Query Execution Logs` rather than
  audit rows, since only queries with `AuditQueryRuns` are audited; record the choice.
- Replace the whole-graph loads (`IgnoreMaxRows` over every approved concept and edge) with paged
  reads.
- Check `.Success` on every read in these four services and in `MemoryToolManager`; a failed read
  fails the run or is reported, never becomes "nothing found".
- Pre-action policy hook: build a real `RunActionParams` (remove the `as unknown as` cast at
  `BaseAgentMiddlewareHook.ts:289`), push the policy message once per action per run, and test it
  through `ExecuteActionWithMiddlewareHooks`.

Done when:
- An integration check runs each action as a restricted user and as an approver, with no injected
  runs or synthesizers, and shows the proposal in the ledger with its prompt run IDs.
- IT225 no longer passes `IncludeAuditLogRuns: false`; it writes a real query run and the proposer
  counts it.
- A unit test shows the refiner stops at its cap and says so.
- A unit test shows a run is refused when judge and proposer models are the same.

### Slice 3. Wave 7 evidence: runs that are really saved, measures that are really measured

Problem: no production path saves an extraction evaluation run. `PromptID`, `AIConfigurationID`
and `EffortLevel` are null on every path, totals come from numbers the caller passes in, and one
path invents a `PromptHash`. That does not meet A68. Scorecard runs are never given answer-accuracy,
leak or load measurements, so five merge-holding measures are unmeasured in every real run.

- `RealPipelineExtractionRunner` persists its run through `PersistExtractionEvaluationRun`.
  Requested-config columns are set by code from the prompt and configuration actually used.
  Totals are read from `MJ: AI Prompt Runs` by ID, in one function. Remove the fallback at
  `ExtractionEvaluationPersistence.ts:352` that makes up a prompt hash; a missing hash fails the
  save.
- Give the scorecard a real source for each merge-holding measure, or mark the measure as one the
  scorecard does not own and remove it from the health rule. For each: answer accuracy and win and
  loss rate (from the latest saved answer evaluation), visibility leaks (from the frozen tests'
  recorded result), load times (from slice 7's database baseline).
- Near-duplicate grouping: pass concept vectors when the graph has an embedding index, so word
  matching is the fallback and the report says which was used (D64). `EvaluatedConceptCount` reports
  the count after filtering.
- Evidence rows are written with raw SQL, which skips Record Changes. Either write through the
  entity layer or state in the table descriptions that these tables are not change-tracked, and make
  the entity flags agree.
- `deleteEvidenceEntityDirectly` clears `GraphScorecardRun.ExtractionEvaluationRunID` before
  deleting an evaluation run (S20).
- Remove the test-only fallback in production code at `GraphEngine.ts:1003`.
- The scorecard's context-items query (`canon-scorecard.service.ts:378`) filters by graph.
- The A62 integration check asserts the specific refusal, not any exception, and reaches the server
  guard.

Done when:
- An integration check runs the real extraction runner on the gold set at draft tier and finds one
  saved run whose config columns are non-null, whose totals equal the sum over its prompt runs, and
  whose `Details` lists every prompt run ID.
- A scheduled-style scorecard run with no caller-supplied measurements has a measured value, or an
  explicit "not owned by the scorecard", for every merge-holding measure.
- The first real scorecard report, produced on a database built from the branch, is attached to the
  PR.

### Slice 4. Metric triggers that tell someone

Problem: a breach writes an event and nothing else. `NotifyUserID`, `NotifyRoleID` and `ActionID`
are stored and never read. A trigger can sit on any concept. The scheduled run's ID is never
recorded on events.

- Apply Q7. On a new breach, notify the named user and role, and run the named action as the
  trigger's `RunAsUserID`. Record on the event who was notified, who was skipped and why.
- Require the trigger's concept to be of type `Metric` (`GraphMetricTriggerGuards.server.ts`,
  `resolveConceptGraphId`). Update IT228's fixtures, which use a `Term`.
- Read `ScheduledJobRunID` from the place the scheduler passes it, and store it on events.
- Add the integration cases IT228 lacks: a breach that outlasts its cooldown stays one open event
  (the 7253 fix); the query run as `RunAsUserID` through `RunQuery`; the query resolved through an
  approved `Measures` edge.
- Confirm Record Changes reads on the event table follow graph Read (A55).

Done when:
- An integration check shows one breach producing one notification to a reader, none to a
  non-reader, and the action run recorded.
- A trigger on a non-Metric concept is refused on create and on update.
- IT228 passes on both databases with the new cases.

### Slice 5. Taxonomy import: tier, backing, duplicates

- Apply Q3 and Q4.
- A second import of the same file before approval creates no new proposals: skip a claim hash that
  already has an open proposal, and report the skip.
- A concept the importer cannot see is not treated as absent and proposed again. Check existence as
  the system user and report "exists, not visible to you" without the name.
- Add restricted-user integration cases: an importer without Use is refused; a dry run by a reader.

Done when: an integration check imports one file twice and the ledger holds one open proposal per
concept, and the new restricted-user cases pass.

### Slice 6. Contradiction sweep that can be switched on

- Apply Q5: store verdicts, and skip a pair whose fingerprints have not changed since its verdict.
- Record the stopping pair, its prompt run ID and the error whenever a sweep stops for a reason other
  than `Completed`, and require that in the artifact test (finding 1253). Decide and record whether a
  failover to a vendor with no key counts as unknown cost.
- Report accuracy (finding 1254): extracted against persisted counts with the reason for each drop,
  the fact that caps are checked before each call, and the target entity of each pre-sweep edge.
- Proposal settlement no longer copies redacted fields back onto a caller's redacted copy
  (`LearningCycleProposalMaterializer.ts:620-632`); add a live case with an overrule and a revealed
  blind review.
- Decide Record Changes coverage for redacted proposals (C15).

Done when: a second sweep over an unchanged graph makes zero judge calls, and a fresh strong-tier
measured run on the slice 4.4 set is committed with honest numbers.

### Slice 7. Measure what was claimed

- Load test at 250,000 concepts and 2,000,000 edges against a real database on both platforms.
  Record first-load time and p95 for context requests and path search. If the single whole-graph
  read does not meet the target, page it.
- After slices 2 and 3: re-run extraction recall and the answer evaluation and record the numbers
  against Q1.
- Citation share (target 90%): measure it or remove the claim.

Done when: the numbers are in the punch list under section B, and each merge-holding target is
either met or waived in writing by the sponsor.

### Slice 8. Nightly PostgreSQL lane

Not a Canon defect, but it is the only PostgreSQL signal on `next` and it has failed since at least
2026-11-30.

- First confirm the cause from a nightly log: the idempotency step re-runs every migration on the
  same database before `mj sync push`. A migration with no table DDL re-runs fully and rebuilds
  views in an older shape; later migrations stop at their first `CREATE TABLE`, so their view
  columns are lost (`CanonApprovedByUser`, `StepType_Virtual`, `RootBaseAgentID`, `OwnerUser`,
  `CommunicationPrincipal`).
- If confirmed, run the idempotency step on a copy of the database (`CREATE DATABASE … TEMPLATE …`)
  or after the sync push. Extend the base-view parity step to virtual fields.

Done when: a manually dispatched run of the workflow on the branch is green, with the run linked.

### Slice 9. Paperwork

- `canon-master-plan.md`: status and change log brought up to the merge.
- `canon-factory-run-log.md`: entries for waves 1 to 8 (it stops at wave 0).
- `canon-factory-run.md`: status "Complete" changed to say what is open, until Q1 is answered.
- Sponsor confirmation of A44 to A74 recorded row by row (C11).
- Documents that still say PostgreSQL 14 corrected to 16 (C5).

### Slice 9b. The same `Load` bypass outside Canon

Slice 6 found that a generated `Load(ID)` calls `super.InnerLoad`, which skips a server subclass's
read guard, and closed it on 7 Canon and security classes. Reading the code suggests the same bypass
in `MJUserConnectedAccountTokenEntityServer`, `MJUserConnectedAccountEntityServer`,
`MJWorkActivityEntityServer` and `MJUserWorkSurfacePreferenceEntityServer`.

- Confirm each with a restricted-user test that fails first, then close it the way slice 6 did.
- Its own PR into `next`, not part of slice 6.

Done when: a restricted user's `Load(ID)` on each class is refused exactly as `RunView` is, and the
tests pass on both databases.

### Slice 10. Who may change Canon caps

Problem: on `MJ: Application Settings` the Developer and Integration roles (including any
Integration API key) hold full create, update and delete, so any holder can raise
`canon.learning.maxDreamCycleCostUSD`, `canon.memoryTools.maxCallsPerTurn`,
`canon.nearDuplicate.maxDirectDbscanConcepts` and the other `canon.*` limits for the whole host.
Slice 1 documents this; the sponsor ruled (6 Dec) that it should be narrowed.

- Restrict create, update and delete of `canon.*` rows to administrators, using MJ's own mechanism
  (an RLS filter on the entity permission, or a Canon settings role), not a check in Canon code.
  Reads stay as they are.
- The rows' "Who may change" text and the guide say the new rule.

Done when:
- A test with a Developer user and one with an Integration API key fail to change a `canon.*` row
  and succeed on a non-Canon setting; an administrator can change both.
- The change ships as metadata (and a migration only if the permission model needs DDL), with the
  PostgreSQL twin when there is one.

### Slice 11. PostgreSQL known failures, cleared in one pass

Every slice, and every fix PR, has accepted the same PostgreSQL known failures (46 entries in
`.github/integration-known-failures/postgresql.json` as of 7 Dec). The sponsor ruled on 7 Dec to clear them
once, at the end, rather than in each slice.

- Use the `/pg-migrate` workflow (the `pg-migrate-v2` skill) to regenerate and verify any PostgreSQL
  migration counterparts that are behind, then work through each remaining entry, fixing the cause.
- Remove each entry from the allowlist in the same commit as its fix, so the gate proves it.

Done when: the allowlist is empty, and the deterministic suite passes on PostgreSQL with
`check-integration-known-failures.mjs` reporting 0 known failures.

## Order and dependencies

1 → 2 → 3 → 7 (7 needs 2 and 3). 4, 5, 6 and 8 are independent of each other and of 2 and 3. 9 is
last. 10 starts after 1 merges and is independent of the rest. 11 runs after every other slice has merged. Q2 gates slice 1; Q6 gates 2; Q7 gates 4; Q3 and Q4 gate 5; Q5 gates 6; Q1 gates 7.

## Out of scope

- The Skip client and Skip-Brain halves of the context bridge (C17); their PRs are open in the Skip
  repositories.
- Embedding-based grouping for the review queue (C13) and the other items in C14.
- Any change to a shipped migration. New schema goes in a new migration pair.
