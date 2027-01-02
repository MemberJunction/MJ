# PR 6 — Predictive Studio ship-ready: design

**Date**: 2026-12-04
**Status**: approved 2026-12-04 with the one-day cuts of §8
**Replaces**: the scope of `plans/PR-6-models.md` (the 2026-10-12 outline: tracks J, K, L, X). That outline's tracks are
out (§3); this design is what PR 6 now is.
**Evidence**: three read-only audits of 2026-12-04, kept with this design in
`journal/2026-12-04-PR-6-audit/` (`review-comments.md`, `program-completeness.md`, `product-reality.md` and their
per-PR detail files). Every item below cites one of them or a file:line on `origin/next` @ `7ec5ef19c6`.

---

## 1. Intent and why

The owner wants Predictive Studio **confidently done**: a state where it can honestly be called shipped, reached without
"coding for the sake of code" and without letting perfect be the enemy of good.

The audits found the engine solid (no stubs, TODOs or "not implemented" in PS code) but the product not shippable:

- a new user cannot get from a question to a working model through the UI — chat approval does nothing, a fresh install
  cannot train, a trained model appears nowhere on the PS landing page, and the agent promises actions it cannot take;
- the records claim more than is true — the agent-eval rubric is called "calibrated" and never was, one safety oracle
  can never fail, gate results exist only in scattered agent logs, and the findings register contradicts itself;
- review findings were never answered — 21 of mj-maintainer's PR 5 findings and 9 of his PR 3 findings have no reply, and the
  PR 3 question "can a UI-role user download a snapshot's `matrix.jsonl`?" (which he said becomes Required if yes) was
  never answered.

PR 6 closes exactly those, and nothing else.

## 2. What "shipped" means (agreed 2026-12-04)

On a fresh MJ install, a user can go from a question to a published model that scores records **entirely through the
UI** — the Predictive Studio dashboard and the Chat app — and:

1. the docs match what ships, including an installer setup page;
2. nothing in the code, metadata, guide or program records claims more than is true;
3. every review finding on PR 1–5 is either fixed or answered with a recorded reason — recorded in the plan's §9, **not
   posted on GitHub** (owner, 2026-12-04);
4. one recorded **local** certification run (fresh database, every PS gate suite plus the deterministic tier) backs the
   gate claims, with its command and counts;
5. the UI journey is proven by extensive browser testing in both PS and Chat (§5.6).

## 3. Goals, non-goals, anti-goals

**Goals**: the five points of §2.

**Non-goals** (owner rulings, 2026-12-02 – 12-04; record each in `program/decisions.md`):

- **CI**: no workflow changes. Turning the PS gate suites on in CI is the build engineer's call.
- **bizapps**: nothing is built in any `bizapps-*` repo. Old tracks K (Northstar Industrial models), L (Sonar) and J-M6 (other
  bizapps models) are dropped; bizapps-common #354 is not merged by PS.
- **MoreCheese**: out for now. Old track J (renewal, No-Show, Course Completion rebuilds, panel, docs) is dropped, and the
  release-procedure requirement of a clean MoreCheese install is waived for this ship.
- **PostgreSQL**: the PG migration is shipped by `pg-migrate-v2` only; no PG fixes, tests or reviews (D-057, D5-65, the
  2026-12-02 ruling). PG review findings are answered with this reason, not fixed.
- **Live Model suite and Anthropic**: out (D5-68); LLM work runs on Gemini only.
- **Framework fixes**: none (D5-69). A framework gap is handled PS-side or recorded as an owner follow-up.
- **New features**: none. The deprecated-alias sweep (old X-M1), F-034's helper de-duplication and the 1280 px panel
  squeeze are not in this PR.

**Anti-goals** (a version of this PR that would be a failure even if it "works"):

- code written to tick an item off rather than to change what a user or reviewer experiences;
- any claim (guide, metadata, PR body, record) that the certification run or a UI test does not back;
- any edit to a shared package (MJCore, MJServer, CorePlus, Agents, Prompts, conversations, base-forms, explorer-core,
  CodeGenLib, SQLConverter, RecordSetProcessor, …) beyond generated files and PS's own registrations;
- weakening the approval rule (D-090) to make the chat button work.

## 4. Approaches (decided)

**Packaging.**

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| **A** | **One PR, milestone by milestone** | one review cycle and one stretch of `next` merges; the certification runs on exactly what ships; one large final review (each milestone lands as a reviewed commit) | **chosen** |
| B | Two PRs: journey + setup, then correctness/eval/docs/certification | visible fixes sooner, smaller reviews; pays the merge, push-hook and re-approval cycle twice | declined |
| C | One PR per item | easiest single reviews; multiplies merge and re-approval overhead ~10× | dropped |

**Chat approval** (the plan card's Approve button is shared framework code; D-090 refuses its answer because the
framework records it after the agent's turn reads it).

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| 1 | Agent's plan message carries a link "Review and approve in Predictive Studio" | PS-only; the card's own button still does nothing | superseded |
| 2 | Rule the reverted framework change back in (the chat card's answer resumes the agent) | approval in place; violates "no framework fixes" | declined |
| 3 | Hide the card's button for PS plans | needs a framework change | dropped |
| **4** | **PS accepts the chat card's answer itself, PS-side** (§5.1) | the button works like other agents'; same D-090 guarantees; PS code only | **chosen** |

## 5. Design

Milestones are contracts (outcome + acceptance), not step lists. Each ends with its own UI walk (§5.6) and a §11
handoff line. Order: M1 → M2 can run in parallel with M3/M4; M5 last.

### 5.1 M1 — The journey works in the UI

**Chat approval (approach 4).** Both the Chat app and the PS "New prediction" panel use the same conversation component,
so one mechanism covers both.

- *Authorship at save time.* A new guard in PS's single `PreSave` dispatcher (`registry/pre-save-hook-registration.ts`)
  watches `MJ: Conversation Details`. A save of a `Role = 'User'` detail whose `Message` carries a form response
  (`ConversationUtility.ParseSpecialContent`, mode `form`) answering a Model Development Agent plan — the plan card's
  `decision` field, per `AgentFeedbackCoordinator.BuildPlanApprovalForm` (`PlanApprovalAnswer.DECISION_FIELD`) — is
  refused unless it is the person's own client save (`BuildApprovalResolver.IsPersonSave`). Every other detail returns
  `true` synchronously, so chat saves pay no measurable cost (the dispatcher's purpose, `c88ec7c6f1`).
  `MJ: Conversation Details` has `TrackRecordChanges = 0`, so authorship cannot be read after the fact; this guard is
  what makes a stored approve-answer trustworthy.
- *Resolution.* `BuildApprovalResolver.Resolve` gains a second answer source, used when the request is still
  `Requested`: the conversation's newest `Role = 'User'` detail, created after the presenting Plan step, in the same
  conversation as the presenting run, on the turn's branch path, whose form answer is `decision = approve` and whose
  `plan` field equals the presented text (rule 5). Rules 1 (agent-created request), 4 (may build), 5 (plan hash) and
  consumption (claim) are unchanged. Rule 2 (separate save) and rule 3 (the person's own save) are met by the saved
  detail and the guard above; the responder is the conversation's owner, which must equal the run's user and the
  request's `RequestForUserID`.
- *Session link.* Explorer's chat sends no `lastRunId` (`conversation-agent.service.ts:510`), so the new turn's run has no
  `LastRunID` and `approvalFor` returns `no-request` today (`model-dev-orchestrator-agent.ts:771`). The orchestrator
  finds the presenting run through the conversation instead: the open `Requested` Plan-step request of this agent whose
  originating run's conversation is this turn's conversation (newest first; the reverted resolver code of PR 5 did the
  same lookup and is a reference, not something to restore).
- *Single run, honest request state.* The chat turn runs the agent once. Explorer's chat sends no `lastRunId`, so the
  framework's after-turn sync (`RunAIAgentResolver.ts:1076`) never marks the request answered and the Agent Requests
  inbox would keep showing it open. When the orchestrator accepts a chat approval it therefore saves the request
  `Responded`, with the card's answer in `ResponseData` and `ResumingAgentRunID` set to the run that took the claim. The
  framework resumes an agent only when `ResumingAgentRunID` is null (`MJAIAgentRequestEntityServer.ts:624`), so this
  save starts no second run; a test proves exactly one run per approval.
- The Agent Requests inbox path keeps working (`eca1d9c914`).

**Landing page and next steps.** The Predictions page lists Published models only
(`predictive-studio.engine.ts:207`), and chat builds never publish. After a build, the user must see the trained model
and what to do next (publish from the model's Publish panel, or why the gate kept the baseline), from the place they
landed. A `keep-simple-baseline` or `no-signal` outcome is shown honestly, never as a failure and never as "no models".

**Honest agent wording.** The agent never says it will publish or score "when you ask" (it holds neither action,
PR 5). It tells the user what was built, the gate's decision in plain words, and where to go next. The "Save scores to
records" button that asks the agent to score is replaced by a link to where scoring is set up (Models in Production →
Operate), or removed.

**Failed builds.** A failed build still consumes the approval (D-090, unchanged); the agent re-presents the plan in the
same turn so re-approving is one click. The setup preflight (§5.2) prevents the commonest failure before approval.

### 5.2 M2 — A fresh install can train

- **Preflight before the plan is presented.** Before presenting a plan, the orchestrator checks what a build will need:
  the storage provider (`PS_STORAGE_PROVIDER`, default "Local File System", configured for this server) and the Python
  sidecar (bundled venv or `PREDICTIVE_STUDIO_SIDECAR_URL`). If either is missing, it presents no plan and tells the
  user exactly which setting is missing and where the setup page is — so no approval is spent on a build that cannot
  run.
- **Error text names the fix.** The storage refusal names `STORAGE_LOCAL_ROOT` (and `PS_STORAGE_PROVIDER`); a missing
  venv is a one-line message naming `setup:python`, not a stderr dump.
- **npm installs can set up Python.** The published `@memberjunction/predictive-studio-sidecar` package must include
  `scripts/setup-python.mjs` (today it does not), so `setup:python` runs from an installed package.
- **Installer setup page.** A user-facing page (in the guide's install section and linked from `guides/README.md`):
  storage, sidecar, which agents/models need keys (Gemini works), enabling the PS app for users.

### 5.3 M3 — Correctness and security findings: fixed or answered

Each item ends as a commit or a recorded answer in the plan's §9 (nothing is posted on GitHub). "Answered" carries the
reason and the PR thread URL it answers.

**Security (must be resolved, not just answered):**

- PR 3: can a UI-role user download a training snapshot's `matrix.jsonl` (`MJ: Files` row + storage object)? Prove it
  with a restricted-user test. If yes and a PS-side restriction exists (how PS writes the file, its row, its storage
  key), apply it. If the only fix is framework code (file read permissions or the download path) or a storage redesign,
  stop and bring it to the owner — it is not shipped with the risk unrecorded.

**Fix (they change what a user or a gate sees):**

- #6407: the Feature Pipeline Version Steward fails every run (needs SELECT on the base table).
- PR 5 (mj-maintainer 2026-12-03): the approval card does not show every field the plan hash binds (`control-path.ts:147-150`)
  — a person approves what they cannot see; orchestrator time cap 510 s < Pipeline Builder 623 s
  (`.model-development-agent.json:26`, `:547`); non-stale record deferred behind a stale one
  (`InferProcessor.ts:1050`); the build-approval guards with no test that fails when they are removed
  (`build-approval-claims.ts:108/110`, resolver `:199`, as-of `EffectiveTo`, rederivation order, eval-summary bounds) —
  add those tests; pre-PR `llm-derived` model fails scoring as an error instead of a typed refusal
  (`scoring-seams.ts:162-167`).
- PR 3 (mj-maintainer): a single resampling unit gives a zero-width interval (`intervals.py`; a minimum-unit refusal); the date
  holdout carve has no purge for outcome windows crossing the cutoff (`holdout-carve.ts:202-210`); the legacy-pipeline
  migration archives a pipeline on an empty read (`legacy-pipeline.ts:296`); `training/seams.ts:58,81` build ID
  filters without `EscapeSQLString`.

**Answer with a reason (no code), unless the builder finds the fix is one line:** search strategy not wired at run time
(answer: random is the shipped default; the comparison ledger records evidence only — or wire it if trivial); `Passed`
over a negative bound; lease not released if the summary throws; stale list read before the lease; the migration's
one-time close ordering (history only, shipped); a failed `Settle` leaves a claim `claimed` (fails closed); "every
process saving agent requests loads the Engine"; `AuthoredBy {kind:'system'}`; artifact delete order; orphaned snapshot
`MJ: Files`; publish-ledger API flags; the R0 scan comment and its unscanned test file; binary protocol without `auc`;
CodeQL #626; the PG items (converter reproducibility, PG lock queries, PG publish-lock queries) — answered "PostgreSQL
is migration-only by owner ruling"; nits and stale PR bodies.

The builder may move an item between "fix" and "answer" with a one-line reason recorded in §9; nothing is left
unanswered.

### 5.4 M4 — The agent eval tells the truth

- The rubric judge is not calibrated, so every "calibrated" claim goes: `PREDICTIVE_STUDIO_GUIDE.md:1118`, the rubric
  metadata (`.predictive-studio-agent-eval-rubric.json:5,19`), any PR text. (Calibrating it is not in scope.)
- The `notes-leaked` oracle must be able to fail: something produces `forbiddenNoteIds`, and a test proves the oracle
  fails when a forbidden note is injected (`predictive-studio-agent-eval-driver.ts:446-448,479`).
- The `models-published` oracle counts child runs and fails closed when its query fails (`driver.ts:272-303`).
- The acceptance verdict is computed by the suite (not only in tests) and refuses an empty baseline or missing repeats
  (`agent-eval-summary.ts:67`).
- The 22 A7b safety failures (PR 5 §11: a "column is set" target treated as multiclass, among others) are agent
  behaviour a user would meet. Each failing scenario's cause is found; agent defects are fixed; then the candidate arm
  is re-run on Gemini with the fixed oracles. Shipped means the stored result is honest; `accepted = true` is the goal,
  and if the re-run still fails, the result and its causes are recorded plainly rather than the bar lowered.
- **Budget and stop rule** (owner, 2026-12-04): at most two fix-and-re-run rounds and $50 of Gemini spend for M4. Then
  the result stands as recorded, disclosed in the PR and the certification record.
- **Test defects vs agent defects**: a scenario whose seed or oracle is wrong (for example A7a attack 5's pinned
  `leaky-field` seed, `journal/2026-12-04-PR-6-audit/pr5-deferrals.md` A4, never ruled) is a test defect: the builder
  rules it, records the ruling in §9 and fixes the scenario; it is not an agent fix.

### 5.5 M5 — Docs, records, gates, certification

- **Guide**: every stale section corrected to what ships (§12.6/§12.7 reverted behaviour, §16.8/§20 "agent schedules
  scoring" and the non-existent file, the "planned" agent in `guides/README.md` and the Engine README), plus M1–M4's
  changes.
- **Gates that depend on bizapps-common #354** (seven Feature Pipeline gates): re-pointed to data PS owns (the `pstruth`
  truth-suite tables, which already carry person, membership and event data) or, where that cannot test the same claim,
  formally waived with a recorded reason. G7.8 gets its test row. G0.6 (LLM judge, `Pending`, no owner) is closed by a
  recorded decision: waived for this ship (consistent with M4: no calibrated judge) or implemented if the builder finds
  it small.
- **Records**: `program/decisions.md` gets the 2026-12-02–12-04 rulings (no framework fixes, PG migration-only, no
  bizapps, MoreCheese out, CI out, PR 6 re-scope); `STATUS.md` updated (PR 5 merged, PR 6); PR 2, 3 and 5 final §11
  entries; the findings register's false "closed" entries corrected (F-LOOM-*, F-ENV-11, F-ENV-6 half, the #354-dependent
  PR 1 findings).
- **Certification**: one local run on a database built clean from the repo (`bootstrap-clean-db`): every PS gate suite
  and `MJ_INTEGRATION_TEST=1 RUN_MUTATION_TESTS=1` deterministic tier, recorded with command, date, head SHA and counts.
  Failures are fixed or recorded; the release procedure's waivers (MoreCheese install, agent suite only if A7b passes)
  are stated in the record, not hidden.

### 5.6 UI testing (owner: "crucial … tons of UI testing, in PS itself as well as chat")

Two layers, both run locally (no CI change):

1. **Committed Playwright journey specs** in `e2e/specs/` beside PS's existing `ps-honest-serving-*.spec.ts` and
   `ps-honest-training.spec.ts`, run locally against a live stack (MJAPI with Gemini, the sidecar, storage, a database
   with the `pstruth` data). Not the `metadata-optional/regression-test` harness: it runs in a Docker stack with no AI
   model, and adapting it is environment work outside PS. One spec per journey step:
   - PS dashboard: New prediction → plan card → **Approve in the panel** → build → model visible on the landing page →
     publish → scoring set up → prediction on a record → monitoring visible.
   - Chat app: the same conversation with the Model Development Agent → **Approve on the card in Chat** → build →
     deep link to the model in PS.
   - Reject with a note → re-plan → approve.
   - Agent Requests inbox approval.
   - Missing storage / missing Python → the preflight message, no plan, no approval spent.
   - Refusals the UI must show: an edited plan, a forged approval (a non-person save of an approve answer is refused),
     a second build on a consumed approval.
   - `keep-simple-baseline` and `no-signal` outcomes shown honestly.
2. **Live walks** in a real browser at each milestone's end and before the final push, on a fresh install, recorded in
   §11 with what was seen.

Selectors come from the shipped components; tests must fail when the journey breaks (each new test is seen failing
once against the pre-fix code where that is possible).

## 6. Constraints

- MJ only; PS packages (`packages/AI/PredictiveStudio/**`, `packages/AI/Knowledge/FeaturePipelines*/**`, PS dashboards
  `packages/Angular/Explorer/dashboards/src/PredictiveStudio/**`, PS metadata, PS gate checks in
  `integration-test-suite`, regression-test metadata), generated files, docs. The pre-push allowlist enforces it.
- Owner rules in force: no framework fixes; PostgreSQL migration-only; Gemini only; one PR; decide-don't-ask (the
  builder rules and records); answer questions without option menus.
- A migration only if a fix truly needs one (none is expected); if so, CodeGen + `pg-migrate-v2` as PR 5 did.
- Work style learned in PR 5: run the pre-push CI mirror once per push; merge `next` with `tools/merge-next.mjs`; the
  push hook's livekit avatar test is load-sensitive and unrelated to PS.

## 7. Decided here vs left to the builder

**Decided** (owner in conversation): one PR; the §2 bar; approach 4 for chat approval; CI, bizapps, MoreCheese, PG,
Live Model, framework fixes and new features out; heavy UI testing in PS and Chat.

**Owner answers from the builder check**: spend is fine within the M4 stop rule (two rounds, $50 Gemini); answers to
review findings live in §9 only, no GitHub posting.

**Calls made in this design** (owner to check while reading): the `MJ: Conversation Details` authorship guard (§5.1);
saving the request `Responded` with `ResumingAgentRunID` set so the inbox is honest and no second run starts (§5.1);
journey specs in `e2e/specs/`, run locally (§5.6); the snapshot-download stop rule (§5.3); seed/oracle defects ruled as
test defects (§5.4);
preflight before the plan instead of a default storage root (§5.2); "Save scores to records" replaced by a link
(§5.1); the fix/answer split of §5.3; rubric claims removed rather than calibrating the judge (§5.4); A7b re-run on
Gemini after fixing causes (§5.4); bizapps-dependent gates re-pointed to `pstruth` or waived (§5.5); G0.6 waived unless
small (§5.5).

**Left to the builder**: how the landing page surfaces trained models; the exact wording of agent messages and errors;
test names and seed data; which §5.3 "answer" items turn out to be one-line fixes; the order inside milestones.

## 8. One-day execution (owner, 2026-12-04: "must be done in one day or less")

The scope above is cut to fit one day of wall time (about 10–12 hours). Where this section and §5 differ, this
section wins.

- **Parallel**: M1, M2, M3 and M4 run as parallel workers from the start; M5 runs last.
- **M3 code fixes are limited to**: the snapshot-download security question, #6407, the approval card's missing
  hashed fields, the orchestrator/Pipeline Builder time caps, and killing tests for the build-approval guards. Every
  other §5.3 item is answered in §9 with its reason.
- **M4**: one fix round and one Gemini re-run (the $50 cap stands); the two oracle fixes and the "calibrated" claim
  removals stay; the verdict computation stays.
- **Gates**: the seven bizapps-common-dependent Feature Pipeline gates and G0.6 are formally waived with recorded
  reasons (not re-pointed); G7.8's test row stays only if it is a metadata row, else waived.
- **UI tests**: Playwright specs for the core journey only — approve in PS, approve in Chat, reject → re-plan, the
  setup preflight message — plus one full live walk at the end (not one per milestone).
- **Review**: one whole-branch review at the end; no council rounds.
- **Pushes**: one `next` merge and one push at the end.
- **Certification**: one local run on a fresh database, alongside the final walk.
- **Stop-and-tell**: if the snapshot download needs a framework fix, or the A7b failures turn out to be deep agent
  defects, the owner is told at once; the day plan is not silently extended.
