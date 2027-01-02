# Gemini Decision 2 as the default decision model — Implementation Plan

> **For the builder agent.** This is a plan-only document. Build exactly what it says, in the task
> order given, on one branch, in one pull request into `next`. Every task names the files, the exact
> change, the tests to add or update, and the command that proves it. Where this plan and the code
> disagree, **stop and report the disagreement in the PR description**; do not improvise a design.
> Line numbers are as of `next` at `a162a3f94` (2026-12-21). Find each anchor by the quoted text,
> not by the number, because `next` moves.

**Goal:** Make Google's Gemini Decision 2 the first model `Default Decision` asks, so every decision
in MJ that does not depend on a calibrated threshold gets a multimodal, 256K-context, frontier
decision model. At the same time, keep the four features that DO act on calibrated thresholds
working exactly as they do today, by routing them through a new `Calibrated Decision` prompt bound
to the models that have fits.

**Architecture:** Two decision prompts instead of one.

| Prompt | Bound to, in order | Used by |
|---|---|---|
| `Default Decision` (exists) | **Gemini Decision 2** / Google (new, Priority 20), Jev / OpenRouter (10), LLM Decision / MemberJunction (5) | everything that does not act on a fitted calibration |
| `Calibrated Decision` (new) | Jev / OpenRouter (10), LLM Decision / MemberJunction (5) | conversation routing, agent discovery, the Memory Manager note gate, duplicate detection |

No runtime algorithm changes. The work is metadata (one new prompt, one new binding), one shared
name constant, four small call-site changes, test updates, and docs.

**Tech stack:** MJ metadata sync JSON, TypeScript, vitest, the MJ integration test tier.

**Prerequisite (done):** PR #7880 (merged) added the `Gemini Decision 2` model record, ID
`009FCACF-4C98-4B8E-AE54-6CFB7B5C0D58`, in `metadata/ai-models/.gemini-decision-models.json`:
`Decision` type, `PowerRank` 62, one Google Inference Provider row (`GeminiDecision`, `APIName`
`gemini-decision-2`, 262,144 input tokens), $0.10 / 1M input, $0 output, **no calibrations**.

---

## 1. Background the builder needs (read before Task 1)

### 1.1 What a decision model is

A decision model (`MJ: AI Model Types.Name=Decision`) answers typed questions about one input in a
single forward pass and writes no text: Likelihood (a probability), Choice (one option plus a
confidence), Score (a level plus a confidence). `AIDecisionRunner.ExecuteDecision`
(`packages/AI/Prompts/src/decision/AIDecisionRunner.ts`) runs one; every caller names a decision
**prompt** (an `MJ: AI Prompts` row whose `AIModelTypeID` is `Decision`), and the prompt's
`MJ: AI Prompt Models` bindings choose the model.

Today MJ ships exactly one decision prompt, `Default Decision`
(`metadata/prompts/.default-decision-prompt.json`, ID `8D3B91E7-D840-4B1B-B7F0-EDB0C77BE6CB`).
Every consumer goes through it.

### 1.2 How the candidate list is built (verified)

`Default Decision` has `SelectionStrategy: "Specific"`, so `BaseModelRunner.buildCandidatesForSpecificStrategy`
(`packages/AI/Prompts/src/BaseModelRunner.ts`) builds the list:

1. **Bound rows first, highest `Priority` first.** `return promptModels.sort((a, b) => (b.Priority || 0) - (a.Priority || 0));` (≈ line 1018). Each row with a `VendorID` gives one `source: 'prompt-model'` candidate on that vendor. The list is never re-sorted afterwards.
2. **Target rank** = `Math.round(Σ(PowerRank × Priority) / Σ Priority)` over the bound rows (`computeTargetPowerRank`, ≈ line 893).
   - Today: (60×10 + 50×5) / 15 = 56.67 → **57**.
   - After this plan, with Gemini Decision 2 at Priority 20: (62×20 + 60×10 + 50×5) / 35 = 59.71 → **60**.
3. **Power-matched fallbacks**: every other active Decision model, ordered by `|PowerRank − target|`, ties to the higher PowerRank (`sortByPowerProximity`, ≈ line 916), each expanded to its active Inference Provider vendors by vendor-row `Priority`. Source `power-match-fallback`.
4. **Selection**: the first candidate the runner has a credential for (`AIDecisionRunner.selectCandidate` → `SelectCandidate`). `LLMDecision` needs no credential, so in CI (no keys) LLM Decision is selected, before and after this plan.

**Predicted `Default Decision` list after this plan** (target 60):

| # | Candidate | Source | Distance |
|---|---|---|---|
| 0 | Gemini Decision 2 / Google / GeminiDecision | prompt-model | — |
| 1 | Jev / OpenRouter / OpenRouterDecision | prompt-model | — |
| 2 | LLM Decision / MemberJunction / LLMDecision | prompt-model | — |
| 3 | Gemini Decision 1 / Google / GeminiDecision | fallback | 1 |
| 4 | Gemini Decision 1 / OpenRouter / OpenRouterDecision | fallback | 1 |
| 5 | Perplexity Decider v1 27B / Perplexity | fallback | 1 |
| 6–7 | Clef / Cloudflare, GPT-6 Luna Decisions / OpenAI (engine load order) | fallback | 2 |
| 8 | Kev-27B / System One Endpoint | fallback | 4 |
| 9 | Clef-flash / Cloudflare | fallback | 6 |
| 10 | Kev-9B / System One Endpoint | fallback | 7 |
| 11–12 | Kev-4B / OpenRouter, then System One Endpoint | fallback | 8 |
| 13 | Kev-0.8B / System One Endpoint | fallback | 15 |
| 14–15 | Mercury Decide / Inception Labs, then OpenRouter | fallback | 16 |
| 16 | SubQ Snap / Subquadratic | fallback | 17 |

The `Decision Reranker` model (`.decision-reranker-model.json`) is type **Reranker**, so it is not in
this pool. Its `APIName` is `Default Decision`, so the reranker asks this prompt and moves to
Gemini Decision 2 automatically. That is intended.

**Who gets Gemini Decision 2.** Hosts with a Google credential the runner can see for `GeminiDecision`:
an `AI_VENDOR_API_KEY__GEMINIDECISION` env var, an `API Key` credential bound to the Google vendor,
the model or the binding row, or a default `API Key` credential (`BaseModelRunner.HasCredentialsAvailable`,
≈ lines 554-591). `AI_VENDOR_API_KEY__GeminiLLM` does **not** count. Hosts without one fall through to
Jev, then LLM Decision, as today.

### 1.3 Calibration, and why a second prompt is needed

Raw decision probabilities are not calibrated. Consumers that compare a probability to a fixed
threshold map it through a Platt fit first (`ApplyPlattCalibration`,
`packages/AI/Core/src/generic/decision.types.ts`): `calibrated = 1 / (1 + e^-(A·logit(raw) + B))`.

Fits live in the answering model's `ModelConfiguration.Decision.Calibrations`, keyed by `Use`,
`Question` and `ResolvedModel` (the exact model the driver reports). The lookup is
`AIEngineBase.FindDecisionCalibration` (`packages/AI/BaseAIEngine/src/BaseAIEngine.ts`, ≈ line 4935):
all three must match exactly. The **prompt is not part of the key**, so moving a consumer to another
prompt keeps every existing fit working.

Shipped fits:

| Model | ResolvedModel | Uses fitted |
|---|---|---|
| Jev | `typesafe/jev-1.13-20260917` | conversation-routing/`continues`, agent-discovery/`agent` + `anyApplies`, memory-note-gate/`note`, duplicate-detection/`duplicate` |
| LLM Decision | `GPT-OSS-120B` | conversation-routing/`continues`, agent-discovery/`agent` + `anyApplies`, duplicate-detection/`duplicate` (no memory-note-gate fit, by design: `memory-note-gate.ts` ≈ 72-74) |
| Gemini Decision 2 | `gemini-decision-2` | **none** |

When the answering model has no fit, each consumer fails safe and loses its decision step:

| Consumer | Fallback with no fit |
|---|---|
| Conversation routing | keeps continuity (single-user) or routes to no agent (multi-person) — never switches |
| Agent discovery | does not inject, logs "treated as unsure" |
| Memory Manager note gate | falls back to `filterByConfidenceAndLength` (self-reported confidence) |
| Duplicate detection | entry check flags nothing; batch marks every candidate `Uncertain` for review |

So binding Gemini Decision 2 first on `Default Decision` alone would silently disable those four
features on every host with a Google key. `Calibrated Decision` keeps them on the fitted models until
Gemini Decision 2 is fitted (Phase 2, §6).

### 1.4 Decisions already made (do not reopen)

| # | Decision | Why |
|---|---|---|
| D1 | Gemini Decision 2 binding on `Default Decision` at **Priority 20** (vendor Google) | First candidate; target rank 60. Any Priority 17–38 gives target 60. |
| D2 | New prompt **`Calibrated Decision`**, bound to Jev/OpenRouter (10) and LLM Decision/MemberJunction (5) — the same bindings `Default Decision` has today | Same models, same fits, same option/question caps, same failover order as today for those four features. |
| D3 | One shared constant `CALIBRATED_DECISION_PROMPT_NAME = 'Calibrated Decision'` in `@memberjunction/ai-core-plus` (`packages/AI/CorePlus/src/decision-calibration.ts`) | Every one of the four consumers already depends on `@memberjunction/ai-core-plus`, and that file is already exported (`index.ts` line 20). No re-exports. |
| D4 | Do **not** change `RunDecisionResolver.DEFAULT_PROMPT_NAME`, `AgentDecisionService.DEFAULT_PROMPT_NAME`, or the Loop `decisionPromptName` default | They also feed uncalibrated paths (Run Decision action/API, inline agent decisions, finishIf, catalog narrowing, payload feedback, flow Decision steps, TaskGraph), which should get Gemini Decision 2. |
| D5 | New Loop agent-type prompt param **`calibratedDecisionPromptName`** (default `'Calibrated Decision'`), read by agent discovery and the memory note gate. `decisionPromptName` no longer drives those two. | Keeps one knob per behaviour. No shipped metadata sets `decisionPromptName` (grep of `metadata/` finds only prose), so no shipped agent changes behaviour. Call this out in the changeset. |
| D6 | Uses that look up a calibration but have **no fit for any model** stay on `Default Decision`: realtime turn moderator, tag match, restricted-field classifier, CodeGen smart fields, rubric evaluators, memory dedupe/contradiction | They take their fallback today with every model, so moving them gains nothing; rubric evaluators fall back to raw confidence and benefit from Gemini Decision 2 directly. |
| D7 | Measurement defaults that measure the four calibrated features follow production to `Calibrated Decision` | A measurement must ask the prompt production asks. |
| D8 | A unit-test guard: every model bound to `Calibrated Decision` must carry fits for conversation-routing, both agent-discovery questions and duplicate-detection | Prevents anyone binding an unfitted model (e.g. Gemini Decision 2 before Phase 2) to the calibrated prompt. |
| D9 | Calibrating Gemini Decision 2 is a **separate, later PR** (Phase 2) | It needs a Google key, labelled corpora (one is private) and live runs. |

### 1.5 Where Gemini Decision 2 lands after this plan (no code change needed for these)

| Feature | Before | After (host with a Google key) |
|---|---|---|
| Content tagging of images, audio, video, PDF (`DecisionTaxonomyClassifier`, no `ModelName` set) | first media-capable credentialed candidate in preview order = Gemini Decision 1 | **Gemini Decision 2** (now index 0) |
| Decision reranker (`DecisionReranker`, SearchEngine `DecisionReRanker`) | Jev | **Gemini Decision 2** |
| Rubric evaluators (Decision / DecisionThenLLM) | Jev; raw confidence | **Gemini Decision 2**; raw confidence (no fit for anyone) |
| Run Decision action / `RunDecision` GraphQL with no prompt | Jev | **Gemini Decision 2** |
| Agent inline decisions, finishIf, catalog narrowing, payload feedback, flow Decision steps, TaskGraph | Jev | **Gemini Decision 2** |
| Scheduler wake gate tier 2 (`WakeGateEvaluator`) | Jev | **Gemini Decision 2** |
| Feature pipelines, InteractiveComponents, FeedbackResolver | Jev | **Gemini Decision 2** |
| Conversation routing, agent discovery, memory note gate, duplicate detection | Jev (calibrated) | **Jev (calibrated), via `Calibrated Decision`** — unchanged |
| Realtime moderator, tag match, restricted-field, CodeGen smart fields, memory dedupe/contradiction | Jev, uncalibrated → fallback | Gemini Decision 2, uncalibrated → same fallback (D6) |

Cost note for the PR description: on text-only work Gemini Decision 2 costs about twice what Jev
does (MJ's memory-gate test: Gemini Decision 1 at $0.0212 vs Jev $0.0099 per 1,000 notes; Decision 2
has Decision 1's price).

---

## 2. Global constraints

- Branch from `next`, named for the work (e.g. `feat/gemini-decision-2-default`), tracking its
  same-named remote. One PR into `next`. Never push to `next` or `main`.
- **Metadata rules** (`metadata/CLAUDE.md` rule 1): every new record has the `primaryKey` given
  below; **no `sync` blocks** in new records. Existing records already carry `sync` blocks — leave
  them exactly as they are. After any local `mj sync push`, revert the write-back it makes to the JSON
  files before committing.
- **No migration.** This is metadata JSON only. Do not hand-write a `*__Metadata_Sync.sql`.
- **No `any`, no `.Get()/.Set()`, no re-exports, PascalCase public members** (`.claude/rules/typescript-style.md`).
- Do not change `BaseModelRunner`, `AIDecisionRunner`, `FindDecisionCalibration`, any calibration value,
  the Gemini Decision 2 model record, or any model's `PowerRank`.
- Do not change the three defaults listed in D4.
- One `minor` changeset listing `@memberjunction/core` and every package whose files change
  (`.claude/rules/changesets.md`, "Which packages to list").
- One database per agent: build your own private database (the `bootstrap-clean-db` skill) before
  `mj sync push`; never push to a shared one.

### Pre-minted IDs (use exactly these)

| Record | `primaryKey.ID` |
|---|---|
| `MJ: AI Prompts` — `Calibrated Decision` | `2FF5F6D2-B36E-457A-8841-22DF01D552E9` |
| `MJ: AI Prompt Models` — Calibrated Decision → Jev / OpenRouter | `C87F9CC9-3842-4412-95E1-7640D4EB4CEB` |
| `MJ: AI Prompt Models` — Calibrated Decision → LLM Decision / MemberJunction | `51DB7AE0-D4BF-46CF-968F-0731DAB7947C` |
| `MJ: AI Prompt Models` — Default Decision → Gemini Decision 2 / Google | `0EEEDF8F-254F-440C-9F8B-84E604DFCABF` |

Before using them, confirm none already exists: `grep -rn "<ID>" metadata metadata-optional` must
print nothing.

---

## 3. Review focus (what reviewers will check first)

1. **Every calibrated consumer with a fit asks `Calibrated Decision`**: routing, discovery, memory note
   gate, duplicate detection. Plus one downstream: Collaboration's space chat routing (Task 9b). Prove each with a unit test that asserts the prompt name it sends.
2. **Nothing else moved**: `RunDecisionResolver`, `AgentDecisionService`, the Loop `decisionPromptName`
   default, inline decisions, finishIf, flow steps, TaskGraph, rubrics, tagging, reranker still ask
   `Default Decision`.
3. **Memory Manager split**: the note gate uses the calibrated prompt; memory dedupe/contradiction
   (`runMemoryDecisionUse` / `buildMemoryDecision`) still use `decisionPromptName()`.
4. **The guard test (D8)** fails if Gemini Decision 2 (or any model without the fits) is bound to
   `Calibrated Decision`.
5. **Integration checks** GD8, KV4, PX5, SM8 assert the new order, and the shared-driver failover hole
   in `AssertDefaultDecisionFailsOverTo` is closed (Task 7.1).
6. **CI still selects LLM Decision** for `Default Decision` and `Calibrated Decision` (no keys).

---

## 4. Tasks

Do them in order. Each ends with a build and test command; do not start the next task with a red one.

### Task 1 — Shared constant (`@memberjunction/ai-core-plus`)

**File:** `packages/AI/CorePlus/src/decision-calibration.ts`

- [ ] Add, below the module doc comment and before `DecisionAnsweringModel`:
  ```typescript
  /**
   * The decision prompt every consumer that acts on a fitted calibration asks: conversation routing,
   * agent discovery, the Memory Manager note gate and duplicate detection. It binds only models that
   * carry fits for those uses (Jev, then LLM Decision), so a calibrated threshold always has a fit to
   * apply. `Default Decision` binds Gemini Decision 2 first, which has no fits yet; a calibrated
   * consumer that asked it would treat every answer as unsure. Bind a model here only after its fits
   * for every use above are in its `ModelConfiguration.Decision.Calibrations`.
   */
  export const CALIBRATED_DECISION_PROMPT_NAME = 'Calibrated Decision';
  ```
- [ ] Update the module doc comment's last paragraph ("Shared by every consumer…") to add: "They ask
  the `Calibrated Decision` prompt ({@link CALIBRATED_DECISION_PROMPT_NAME})."
- [ ] Test: add `packages/AI/CorePlus/src/__tests__/decision-calibration.test.ts` (or extend an existing
  test of this module if one exists) asserting the constant equals `'Calibrated Decision'`.
- [ ] `cd packages/AI/CorePlus && pnpm run build && pnpm test` → green.

### Task 2 — Metadata: the new prompt and the new binding

#### 2a. Create `metadata/prompts/.calibrated-decision-prompt.json`

Mirror `.default-decision-prompt.json` exactly, except name, description, IDs and no `sync` blocks:

```json
[
  {
    "fields": {
      "Name": "Calibrated Decision",
      "Description": "The decision prompt for consumers that act on a fitted calibration: conversation routing, agent discovery, the Memory Manager note gate and duplicate detection. It binds only decision models that carry calibrations for those uses (Jev, then LLM Decision), so their thresholds always have a fit to apply. Bind a model here only after its fits for every one of those uses are in its ModelConfiguration.Decision.Calibrations. Default Decision is the prompt for everything else. Callers normally pass the state explicitly, so the template only renders a state passed as template data.",
      "TypeID": "@lookup:MJ: AI Prompt Types.Name=Chat",
      "TemplateText": "@file:templates/system/default-decision.template.md",
      "Status": "Active",
      "AIModelTypeID": "@lookup:MJ: AI Model Types.Name=Decision",
      "SelectionStrategy": "Specific",
      "PowerPreference": "Highest",
      "ParallelizationMode": "None",
      "ResponseFormat": "Any",
      "OutputType": "string",
      "ValidationBehavior": "None",
      "MaxRetries": 0,
      "PromptRole": "System",
      "PromptPosition": "First",
      "CategoryID": "@lookup:MJ: AI Prompt Categories.Name=MJ: System"
    },
    "relatedEntities": {
      "MJ: AI Prompt Models": [
        {
          "fields": {
            "PromptID": "@parent:ID",
            "ModelID": "@lookup:MJ: AI Models.Name=Jev",
            "VendorID": "@lookup:MJ: AI Vendors.Name=OpenRouter",
            "Priority": 10
          },
          "primaryKey": { "ID": "C87F9CC9-3842-4412-95E1-7640D4EB4CEB" }
        },
        {
          "fields": {
            "PromptID": "@parent:ID",
            "ModelID": "@lookup:MJ: AI Models.Name=LLM Decision",
            "VendorID": "@lookup:MJ: AI Vendors.Name=MemberJunction",
            "Priority": 5
          },
          "primaryKey": { "ID": "51DB7AE0-D4BF-46CF-968F-0731DAB7947C" }
        }
      ]
    },
    "primaryKey": { "ID": "2FF5F6D2-B36E-457A-8841-22DF01D552E9" }
  }
]
```

- Reuse the existing template file (`metadata/prompts/templates/system/default-decision.template.md`,
  content `{{ state | safe }}`). Do not copy it.
- `metadata/prompts/.mj-sync.json` uses `filePattern: "**/.*.json"`, so the file is picked up with no
  config change. Confirm `CategoryID` in the file overrides the directory default (it does for
  `Default Decision`).
- Three consumers match the prompt by name **case-sensitively with `Status === 'Active'`** (TagEngine,
  RestrictedField, CodeGen). They stay on `Default Decision` (D6), but keep `Status: "Active"` and the
  exact name anyway.

#### 2b. Edit `metadata/prompts/.default-decision-prompt.json`

- [ ] Insert, as the **first** element of `relatedEntities["MJ: AI Prompt Models"]`:
  ```json
  {
    "fields": {
      "PromptID": "@parent:ID",
      "ModelID": "@lookup:MJ: AI Models.Name=Gemini Decision 2",
      "VendorID": "@lookup:MJ: AI Vendors.Name=Google",
      "Priority": 20
    },
    "primaryKey": { "ID": "0EEEDF8F-254F-440C-9F8B-84E604DFCABF" }
  },
  ```
- [ ] Replace `fields.Description` with:
  "The decision prompt used when no other is named: by the Run Decision action, by loop agents' inline decisions, flow Decision steps, rubric evaluators, content tagging, the decision reranker and the scheduler's wake gate. Its bindings choose the decision model: Gemini Decision 2 on Google first, then Jev, then LLM Decision. Consumers that act on a fitted calibration (conversation routing, agent discovery, the Memory Manager note gate, duplicate detection) ask Calibrated Decision instead, because Gemini Decision 2 has no calibrations yet. Callers normally pass the state explicitly, so the template only renders a state passed as template data."
- [ ] Do **not** touch the existing two rows, their `sync` blocks, or the record's `sync` block.

#### 2c. Validate and push to your private database

- [ ] `npx mj sync validate --dir=metadata --include="prompts"` → no errors.
- [ ] On your **private** database (built with the `bootstrap-clean-db` skill, migrations up to date):
  `npx mj sync push --dir=metadata --include="prompts" --dry-run`, read it (expect: 1 prompt created,
  3 prompt-model rows created, 1 prompt updated — nothing else), then push for real.
- [ ] Verify in SQL:
  ```sql
  SELECT p.Name, m.Name AS Model, v.Name AS Vendor, pm.Priority, pm.Status
  FROM __mj.AIPromptModel pm
  JOIN __mj.AIPrompt p ON p.ID = pm.PromptID
  JOIN __mj.AIModel m ON m.ID = pm.ModelID
  LEFT JOIN __mj.AIVendor v ON v.ID = pm.VendorID
  WHERE p.Name IN ('Default Decision', 'Calibrated Decision')
  ORDER BY p.Name, pm.Priority DESC;
  ```
  Expected: Calibrated Decision → Jev/OpenRouter 10, LLM Decision/MemberJunction 5; Default Decision →
  Gemini Decision 2/Google 20, Jev/OpenRouter 10, LLM Decision/MemberJunction 5. If `pm.Status` is not
  `Active` on the new rows, set `"Status": "Active"` explicitly in the JSON and push again.
- [ ] Revert the `sync` write-back the push made in both JSON files (`git diff metadata/prompts` must
  show only the changes in 2a and 2b).

### Task 3 — Guard test for the bindings (D8)

**File (new):** `packages/AI/BaseAIEngine/src/__tests__/DecisionPromptBindings.test.ts`

Model it on `DecisionCalibrationSeed.test.ts` in the same folder (fs-only, reads `metadata/` relative to
the test file, imports only types).

- [ ] Read `metadata/prompts/.default-decision-prompt.json`, `metadata/prompts/.calibrated-decision-prompt.json`
  and every `metadata/ai-models/.*.json` (skip `.mj-sync.json`).
- [ ] Tests:
  1. `Default Decision binds Gemini Decision 2 on Google first` — the binding with the highest
     `Priority` names `@lookup:MJ: AI Models.Name=Gemini Decision 2` and `…Vendors.Name=Google`, and its
     Priority is strictly greater than Jev's.
  2. `Default Decision still binds Jev (10) and LLM Decision (5)`.
  3. `Calibrated Decision binds exactly Jev/OpenRouter (10) and LLM Decision/MemberJunction (5)`.
  4. `Calibrated Decision has the same template, type, strategy and category as Default Decision`.
  5. **The guard:** for every model bound to `Calibrated Decision`, its record's
     `ModelConfiguration.Decision.Calibrations` contains an entry for each of
     `conversation-routing/continues`, `agent-discovery/agent`, `agent-discovery/anyApplies`,
     `duplicate-detection/duplicate`. (`memory-note-gate/note` is checked only for Jev; LLM Decision
     has none by design — assert that explicitly with a comment pointing at `memory-note-gate.ts`.)
     The failure message must say: "Bind a model to Calibrated Decision only after its fits for these
     uses are in its ModelConfiguration.Decision.Calibrations (see plans/gemini-decision-2-default-decision-PLAN.md §6)."
  6. `Gemini Decision 2 is not bound to Calibrated Decision` (explicit, so Phase 2 must change it on purpose).
- [ ] Run it the way the package runs tests: `cd packages/AI/BaseAIEngine && pnpm test` → green.
  Temporarily bind Gemini Decision 2 to `Calibrated Decision` locally to see test 5 fail with the
  message above, then revert. Note in the PR that you did this.

### Task 4 — Conversation routing asks `Calibrated Decision`

**File:** `packages/Angular/Generic/conversations/src/lib/utils/decision-routing.ts` (≈ lines 98-102)

- [ ] Import `CALIBRATED_DECISION_PROMPT_NAME` from `@memberjunction/ai-core-plus` (the file already
  imports `ROUTING_CONTINUES_CALIBRATION_KEY` from there; extend that import).
- [ ] Add `PromptName: CALIBRATED_DECISION_PROMPT_NAME,` to the `RunDecisionParams` literal:
  ```typescript
  const params: RunDecisionParams = {
      State: BuildRoutingState(input),
      Questions: BuildRoutingQuestions(input),
      PromptName: CALIBRATED_DECISION_PROMPT_NAME,
      TimeoutMS: timeoutMs
  };
  ```
  `RunDecisionParams.PromptName` already exists (`packages/GraphQLDataProvider/src/graphQLAIClient.ts`
  ≈ line 2350); the server resolves it in `RunDecisionResolver` (≈ lines 187-188). Do **not** change
  `RunDecisionResolver.DEFAULT_PROMPT_NAME` (D4).
- [ ] Update the doc comments that say routing uses `Default Decision`:
  `message-input.component.ts` (≈ line 696) and `conversation-chat-area.component.ts` (≈ line 1056)
  in the same package.
- [ ] Test: `packages/Angular/Generic/conversations/src/__tests__/decision-routing.test.ts` (≈ lines
  181-184 check `TimeoutMS/State/Questions`) — add `expect(params.PromptName).toBe('Calibrated Decision');`.
- [ ] `cd packages/Angular/Generic/conversations && pnpm run build && pnpm test` → green.

### Task 5 — Agents: discovery and the memory note gate ask `Calibrated Decision`

#### 5a. New Loop prompt param

**File:** `packages/AI/Agents/src/agent-types/loop-agent-prompt-params.ts`

- [ ] Next to `decisionPromptName` (interface ≈ line 503), add:
  ```typescript
  /**
   * Name of the decision prompt for the decisions that act on a fitted calibration: agent discovery
   * and the Memory Manager note gate. It must bind only models with fits for those uses.
   * `decisionPromptName` does not affect them.
   * @default 'Calibrated Decision'
   */
  calibratedDecisionPromptName?: string;
  ```
- [ ] In `DEFAULT_LOOP_AGENT_PROMPT_PARAMS` (≈ line 750, next to `decisionPromptName: 'Default Decision',`),
  add `calibratedDecisionPromptName: CALIBRATED_DECISION_PROMPT_NAME,` (import from `@memberjunction/ai-core-plus`).
- [ ] Update the `decisionPromptName` doc comment to say it does not drive agent discovery or the note
  gate any more, and name the new param.
- [ ] If the agent-type metadata documents prompt params in prose (`metadata/agent-types/.agent-types.json`
  ≈ line 155 mentions `decisionPromptName`), add one sentence about `calibratedDecisionPromptName` there.
  This is metadata, so it is covered by the `minor` changeset.

#### 5b. Agent discovery

**File:** `packages/AI/Agents/src/helpers/prompt/AgentPromptContextAndDiscoveryHelper.ts` (≈ lines 429-432)

- [ ] Replace the prompt-name expression with:
  ```typescript
  const promptName =
      typeof promptParams.calibratedDecisionPromptName === 'string' && promptParams.calibratedDecisionPromptName.trim().length > 0
          ? promptParams.calibratedDecisionPromptName
          : CALIBRATED_DECISION_PROMPT_NAME;
  ```
  It flows on unchanged into `DecisionPromptOptionCap(...)` (≈ 531, 625) and `PromptName: promptName`
  (≈ 596). Do not touch the other helpers that read `decisionPromptName` (AgentDecisionsHelper,
  AgentTurnToolsAndFinishIfHelper, AgentPromptCatalogAndNarrowingHelper, AgentPayloadHelper,
  PayloadFeedbackManager) — they are uncalibrated (D4).

#### 5c. Memory Manager note gate (only the gate)

**File:** `packages/AI/Agents/src/memory-manager-agent.ts`

- [ ] Add a private method next to `decisionPromptName()` (≈ lines 1794-1798):
  ```typescript
  /** The note gate's decision prompt: its agent-type prompt params' `calibratedDecisionPromptName`, else `Calibrated Decision`. */
  private calibratedDecisionPromptName(): string {
      const name = this._runPromptParams?.calibratedDecisionPromptName;
      return typeof name === 'string' && name.trim().length > 0 ? name : CALIBRATED_DECISION_PROMPT_NAME;
  }
  ```
- [ ] Use it at the gate's two call sites only: the question cap
  `MemoryNotePromptQuestionCap(AIEngine.Instance, this.decisionPromptName())` (≈ line 1347) and the gate
  call's `PromptName: this.decisionPromptName(),` (≈ line 1393). **Before editing, confirm both lines are
  inside the note-gate path** (the method that ends in `if (!verdict.Calibrated) { … filterByConfidenceAndLength … }`,
  ≈ 1466-1469). If either is shared with dedupe/contradiction, stop and report.
- [ ] Leave `buildMemoryDecision` (≈ 1774-1783, `PromptName: this.decisionPromptName()`) and everything
  under `runMemoryDecisionUse` unchanged — memory dedupe and contradiction stay on `Default Decision` (D6).
- [ ] `memory-note-gate.ts` ≈ 417-419 has a default parameter `promptName: string = 'Default Decision'`.
  Change it to `promptName: string = CALIBRATED_DECISION_PROMPT_NAME` and its doc (≈ 415).

#### 5d. Tests (`packages/AI/Agents/src/__tests__/`)

- [ ] `agent-decisions.test.ts` ≈ 154: keep the `decisionPromptName` assertion; add
  `expect(DEFAULT_LOOP_AGENT_PROMPT_PARAMS.calibratedDecisionPromptName).toBe('Calibrated Decision');`.
- [ ] `agent-decision-discovery.test.ts`: ≈ 640 `expect(asked.PromptName).toBe('Default Decision')` →
  `'Calibrated Decision'`; ≈ 338 and ≈ 822 fixtures that name `'Default Decision'` → the calibrated
  prompt; ≈ 723 (override `'Routing Decision'`) → set the override through `calibratedDecisionPromptName`.
  Add one test: setting only `decisionPromptName` to `'Something Else'` does **not** change the prompt
  discovery asks.
- [ ] `memory-manager-decision-gate.test.ts` ≈ 533-544 (override `'Memory Decision'`): move the
  override to `calibratedDecisionPromptName`; add a test that the gate asks `'Calibrated Decision'` by
  default; add a test that `decisionPromptName` alone does not change the gate's prompt.
- [ ] `memory-manager-decision-uses.test.ts` ≈ 126 mocks Prompts with `'Default Decision'` and
  `'Memory Decision'`: add `'Calibrated Decision'` to the mock list only if a test now needs it; add one
  assertion that dedupe/contradiction still ask `'Default Decision'` by default.
- [ ] `memory-note-gate.test.ts` ≈ 344, 352, 364 pass the name explicitly; update only if they rely on
  the default.
- [ ] `cd packages/AI/Agents && pnpm run build && pnpm test` → green.

### Task 6 — Duplicate detection asks `Calibrated Decision`

**File:** `packages/AI/Vectors/Dupe/src/reasoning/DecisionReasoningProvider.ts`

- [ ] ≈ line 155: `public static readonly DEFAULT_PROMPT_NAME = 'Default Decision';` →
  `public static readonly DEFAULT_PROMPT_NAME = CALIBRATED_DECISION_PROMPT_NAME;` (import from
  `@memberjunction/ai-core-plus`, already a dependency). Keep the member name: the measurement rig
  imports it. Update its doc comment.
- [ ] The prompt-not-found error (≈ line 200) uses the constant already; check the message still reads well.
- [ ] Tests (`packages/AI/Vectors/Dupe/src/__tests__/`): `DecisionReasoningProvider.test.ts` ≈ 61
  (fixture prompt name), ≈ 175-181 (`'runs the Default Decision prompt as the context user'` → rename to
  "Calibrated Decision"), ≈ 529 (`expectFailed(output, 'Default Decision')`);
  `DecisionThenPromptReasoningProvider.test.ts` ≈ 72; `duplicateRecordDetectorDecision.test.ts` ≈ 274;
  `duplicateRecordDetectorEntryCheck.test.ts` ≈ 177. Change each fixture/mock that stands for the
  production prompt to `'Calibrated Decision'`.
- [ ] `cd packages/AI/Vectors/Dupe && pnpm run build && pnpm test` → green.

### Task 7 — Measurement defaults follow production (D7)

- [ ] `packages/TestingFramework/Engine/src/decision-eval/types.ts` ≈ line 52
  `export const DEFAULT_DECISION_PROMPT_NAME = 'Default Decision';` — this is the routing and discovery
  eval default. Change to `CALIBRATED_DECISION_PROMPT_NAME` (import from `@memberjunction/ai-core-plus`).
  Keep the exported name. Update `discovery-types.ts` ≈ 98 doc ("Defaults to `Calibrated Decision`, the
  prompt production's discovery asks.").
- [ ] Tests: `DecisionEvalDriver.test.ts` ≈ 43, ≈ 260 and `DecisionEvalDriver.discovery.test.ts` ≈ 61,
  ≈ 263 — update expectations of the default. `decision-eval-scorecard.test.ts` ≈ 22 only stamps a name;
  leave it.
- [ ] `packages/TestingFramework/integration-test-suite/rigs/memory-note-gate-measurement.ts` ≈ 47
  `const DEFAULT_DECISION_PROMPT = 'Default Decision';` → `'Calibrated Decision'` (import the constant).
- [ ] `.../rigs/dupe-check-measurement.ts` ≈ 233 `readFlag(argv, 'decision-prompt') ?? 'Default Decision'`
  → `?? DecisionReasoningProvider.DEFAULT_PROMPT_NAME` (≈ 195 already uses that constant).
- [ ] Rig tests that encode the default: `src/__tests__/dupe-check-measurement/evaluator.test.ts` ≈ 858,
  ≈ 1040 and `report-writer.test.ts` ≈ 95, 139, 155 — update only where they assert the default.
- [ ] Leave alone: `pipeline-type-measurement/args.ts` ≈ 18 and `rigs/feature-pipeline-type-measurement.ts`
  (they measure an uncalibrated use); but fix their comments that say "`Default Decision` binds Jev
  first" (`feature-pipeline-type-measurement.ts` ≈ 64, `pipeline-type-measurement/models.ts` ≈ 6-7).
- [ ] `cd packages/TestingFramework/Engine && pnpm run build && pnpm test` and
  `cd packages/TestingFramework/integration-test-suite && pnpm run build && pnpm test && pnpm run check:rigs` → green.

### Task 8 — Integration checks (`packages/TestingFramework/integration-test-suite/src/checks/`)

#### 8.1 Shared helpers — `decision-fixtures.ts`

- [ ] `ExpectedSelection` (≈ lines 234-238): replace `candidates.slice(0, 2)` with the bound candidates,
  however many there are:
  ```typescript
  /** The first bound (`prompt-model`) candidate the runner has a credential for: what the prompt selects. */
  export function ExpectedSelection(...): string {
      const bound = candidates.filter(c => c.source === 'prompt-model');
      const first = bound.find(c => probe.HasCredentials(c, prompt, params));
      return first ? first.model.Name : 'none';
  }
  ```
- [ ] **Shared-driver hole** in `AssertDefaultDecisionFailsOverTo` (≈ lines 265-287). Today it makes
  every scripted driver class except the target's unavailable. Gemini Decision 1 and 2 share
  `GeminiDecision`, so when the target is Gemini Decision 1 (GD8) on a host with a Google credential,
  the scripted driver answers as Gemini Decision 2 and the check fails. Fix it by making the stand-in
  fail **by model**: the stand-in should return `ServiceUnavailable` for any call whose
  `DecisionParams.Model` (the vendor row's `APIName`; see `decision.types.ts` ≈ 127) differs from the
  target candidate's `APIName`. Implement this in `decision-test-double.ts` as an option on the
  registration (e.g. `RegisterScriptedDecision({ ..., AnswerOnlyModel: target.APIName })`), keep the
  existing per-class behaviour as the default, and use the new option from
  `AssertDefaultDecisionFailsOverTo`. Add a unit test of the stand-in for the new option if the test
  double has unit tests; otherwise cover it through GD8.
- [ ] Update `decision-test-double.ts` header comments (≈ 14-19, ≈ 34-38): Gemini Decision 2 is now
  bound to `Default Decision`; Gemini Decision 1 is a power-matched fallback.

#### 8.2 GD8 — `gemini-decisions.checks.ts`

- [ ] `assertGeminiFallbackPlacement` (≈ 500-515):
  - `candidates[0]` → `'Gemini Decision 2 / Google / GeminiDecision'`, source `prompt-model`;
  - `candidates[1]` → `'Jev / OpenRouter / OpenRouterDecision'`; `candidates[2]` →
    `'LLM Decision / MemberJunction / LLMDecision'`; both source `prompt-model`;
  - `Assert(googleIdx > 2, …)` → `AssertEqual(googleIdx, 3, 'Gemini Decision 1 on Google is the first fallback at target rank 60')`;
  - keep "OpenRouter route immediately follows Google" and "Mercury after Gemini Decision 1".
- [ ] `assertUnboundDefaultDecision` (≈ 528): accept `'Gemini Decision 2'` as well as Jev and LLM Decision.
- [ ] Header comment (≈ 33-37) and the check `Name` (≈ 618): rewrite to "Default Decision binds Gemini
  Decision 2, Jev and LLM Decision in that order; Gemini Decision 1 on Google then OpenRouter are the
  first power-matched fallbacks at distance 1 from target rank 60…".

#### 8.3 New check GD9 — the two prompts' bindings

- [ ] Add `GD9` to `gemini-decisions.checks.ts` (deterministic, no network, scripted drivers registered
  as the other GD checks do):
  - `Default Decision`'s candidates start with Gemini Decision 2 / Google (prompt-model), then Jev, then LLM Decision;
  - `Calibrated Decision` resolves from `AIEngine.Instance.Prompts` (Active, Decision type) and its
    candidates start with Jev / OpenRouter then LLM Decision / MemberJunction (prompt-model), with no
    Gemini Decision 2 binding;
  - with no credentials for Google or OpenRouter, both prompts select LLM Decision (use `ExpectedSelection`);
  - with a scripted Google credential, `Default Decision` selects Gemini Decision 2 and `Calibrated
    Decision` does not (it is not a candidate there except as a power-matched fallback, which is never
    reached while LLM Decision succeeds).
- [ ] `src/__tests__/check-registry.test.ts` ≈ 397: `['gemini-decisions', GeminiDecisionsChecks, 8]` → `9`,
  and update the trailing comment.

#### 8.4 KV4 — `systemone-kev.checks.ts`

- [ ] `assertPreExistingOrder` (≈ 600-625): first three candidates Gemini Decision 2, Jev, LLM Decision
  (all `prompt-model`); `indexOf(candidate) > 1` → `> 2`; the `otherDecisionModels` filter must also
  exclude `'Gemini Decision 2'`; `before.slice(2)` → `before.slice(3)`.
- [ ] `expectedSelection` (≈ 628-632): use the shared `ExpectedSelection` (or `slice(0, 3)`).
- [ ] ≈ 674: accept `'Gemini Decision 2'`. ≈ 734: `kev > 1` → `> 2`.
- [ ] Header (≈ 19-25), comment (≈ 715-716), `Name` (≈ 1177): reword the order.

#### 8.5 PX5 — `perplexity-decider.checks.ts`

- [ ] `requireDeciderBehindBoundModels` (≈ 391-401): first three candidates as above; `indexOf(decider!) > 1` → `> 2`.
- [ ] `expectedSelection` (≈ 406): shared helper or `slice(0, 3)`. ≈ 434: accept `'Gemini Decision 2'`.
- [ ] Header (≈ 19-23), message (≈ 526), `Name` (≈ 563).

#### 8.6 SM8 — `subq-mercury-decisions.checks.ts`

- [ ] `assertNewModelsLast` (≈ 550-565): first three candidates as above; `candidates.length > 2 + …` → `3 + …`.
  "SubQ Snap and Mercury Decide last" still holds at target 60 (distances 16-17 vs Kev-0.8B's 15).
- [ ] ≈ 585: accept `'Gemini Decision 2'`.
- [ ] Comments ≈ 113 and ≈ 550-553: "target rank (57, the priority-weighted mean of Jev's 60 and LLM
  Decision's 50)" → "(60, the priority-weighted mean of Gemini Decision 2's 62 ×20, Jev's 60 ×10 and LLM
  Decision's 50 ×5)". Header (≈ 29-32), `Name` (≈ 671).

#### 8.7 Checks that need no change (verify, do not edit)

`cloudflare-clef.checks.ts` (runs use `override`), `agent-decisions-switch.checks.ts` (counts
`Default Decision` runs only; inline decisions stay on `Default Decision`), `rubrics.checks.ts` (comment
≈ 35-36 only — update the wording), `content-pipeline.checks.ts` CP24/CP26 (name Gemini Decision 1).

**Live-tier note:** CP26 sets `AI_VENDOR_API_KEY__GEMINIDECISION` and the key dictionary caches it
process-wide (`packages/AI/Core/src/generic/apiKeyDictionary.ts` ≈ 28-58). In the live run, any
`Default Decision` caller after CP26 will select Gemini Decision 2. That is now the intended production
behaviour; if a later live check assumes Jev, fix that check, not the cache.

#### 8.8 Suite metadata and the suite doc

- [ ] `metadata-optional/integration-test/tests/integration/.IT172-gemini-decisions.json` (description
  and summary, lines ≈ 5 and 8: "GD8 Default Decision keeps Jev and LLM Decision first… distance 4 from
  target rank 57") — rewrite for the new order and add GD9.
- [ ] `.IT109-systemone-kev.json`, `.IT110-perplexity-decider.json`, `.IT121-subq-mercury-decisions.json`
  (line ≈ 5 each): "Jev on OpenRouter, then LLM Decision… first of Jev and LLM Decision" → the new order.
- [ ] `packages/TestingFramework/integration-test-suite/docs/ai-suite.md` lines ≈ 369, 385, 417, 426,
  470, 515: same rewording; ≈ 515 "distance 4 from target rank 57" → "distance 1 from target rank 60".
- [ ] `npx mj sync validate --dir=metadata-optional/integration-test` → no errors.

### Task 9 — Docs

Rewrite each statement in place so the doc reads as true today; do not append "update:" notes.

| File (≈ line) | Change |
|---|---|
| `packages/AI/Prompts/README.md` (306-319, Decisions) | Two prompts: `Default Decision` (Gemini Decision 2, Jev, LLM Decision) and `Calibrated Decision` (Jev, LLM Decision) and which consumers ask which; calibration paragraph names `Calibrated Decision` |
| `packages/AI/Agents/docs/loop-agent-decisions.md` (62, 85, 129, 133, 149-150, 164-165, 168-193) | `calibratedDecisionPromptName`; discovery and the note gate ask `Calibrated Decision`; the Calibration section explains how to promote a model (§6) |
| `packages/AI/Agents/README.md` (≈ 147 "Decision models", ≈ 306) | new param; which prompt each use asks |
| `packages/MJServer/README.md` (1244-1246, 1256) | routing asks `Calibrated Decision`; `RunDecision` with no prompt uses `Default Decision` (Gemini Decision 2 first) |
| `packages/AI/Vectors/Dupe/README.md` (288-289, 321, 358-359) and `guides/DUPLICATE_MANAGEMENT_GUIDE.md` (453, 517, 975) | duplicate detection asks `Calibrated Decision` |
| `guides/RUBRICS_GUIDE.md` (566, 603, 611) and `packages/Rubrics/Engine/README.md` (70), `packages/Rubrics/Engine/src/providerRecords.ts` (≈ 455, comment) | `Default Decision` binds Gemini Decision 2, Jev, LLM Decision |
| `packages/AI/Providers/Gemini/readme.md` (≈ 218-224) | Gemini Decision 2 is bound first to `Default Decision` (Priority 20); Gemini Decision 1 is the first power-matched fallback (distance 1, target 60); no calibration yet, so calibrated uses ask `Calibrated Decision` |
| `packages/AI/Providers/OpenRouter/README.md` (67, 84, 102, 112-123), `Cloudflare/README.md` (32, 47), `SystemOne/README.md` (89-91, 146, 196, 204), `Inception/README.md` (53-55) | "Jev, then LLM Decision" → the new order; recompute any stated distance from target rank 60 using §1.2 |
| `packages/TestingFramework/integration-test-suite/README.md` (124-155, fitting a calibration) | add: after fitting, a model may be bound to `Calibrated Decision` (see §6 of this plan) |
| `metadata-optional/decision-eval/matrix/example.json` (≈ 11) | comment/text naming the default prompt |
| `packages/AI/CorePlus/src/conversation-routing-decision.ts` doc comments | mention routing asks `Calibrated Decision` |

Grep afterwards; each of these must return only intentional hits:
```bash
grep -rn "Jev and LLM Decision first\|tries \`Jev\` and \`LLM Decision\` first\|target rank 57\|target rank (57" --include=*.md --include=*.ts --include=*.json . | grep -v node_modules | grep -v /dist/ | grep -v CHANGELOG
```

### Task 9b — Downstream: `bizapps-collaboration` server-side space chat routing (separate PR in that repo)

`packages/CoreEntitiesServer/src/space-chat-decision-routing.ts` in
[bizapps-collaboration](https://github.com/MemberJunction/bizapps-collaboration) is a **fifth calibrated
consumer, outside this repo**. It calls `new AgentDecisionService().Ask({ State, Questions, ContextUser, … })`
with no `PromptName`, so it asks `Default Decision`, then applies `ROUTING_CONTINUES_CALIBRATION_KEY`.
Once Gemini Decision 2 answers `Default Decision`, that lookup finds no fit and space chat stops
routing messages to an agent on any host with a Google credential. Nothing errors.

- [ ] Open a PR there that passes `PromptName: CALIBRATED_DECISION_PROMPT_NAME` to `Ask`. If that repo
  must still run on an MJ version without the new prompt, use it only when
  `AIEngine.Instance.Prompts` contains it, and otherwise pass nothing: `Ask` returns
  `success: false` for a prompt it cannot find.
- [ ] Update the comments there that say routing uses `Default Decision`.
- [ ] Look at the hardcoded credential list in the same file (≈ lines 52-66): it has no
  `AI_VENDOR_API_KEY__GEMINIDECISION`. The calibrated prompt does not bind Gemini, so leave it out
  until Phase 2, then add it.
- [ ] **Release order:** no host may take the MJ release carrying this plan before the Collaboration
  release carrying this change. Say so in both PR descriptions and in the changeset.
- [ ] Before merging, repeat the search in every downstream repo for other consumers:
  `grep -rnE "AgentDecisionService|RunDecision|ExecuteDecision|FindDecisionCalibration|Default Decision" --include=*.ts`.
  As of 2026-12-22, a grep of every BizApps repo, Skip, Izzy, SaaS, Platform and the Learning Hub found
  only this one.

### Task 10 — Changeset

**File (new):** `.changeset/gemini-decision-2-default-decision.md`

- [ ] `minor` for every listed package (metadata changed). List `@memberjunction/core` plus every
  package whose tracked files you changed — expected: `@memberjunction/ai-core-plus`,
  `@memberjunction/ai-agents`, `@memberjunction/ng-conversations`, `@memberjunction/ai-vector-dupe`,
  `@memberjunction/testing-engine`, `@memberjunction/integration-test-suite`,
  `@memberjunction/ai-engine-base` (new test), `@memberjunction/ai-gemini` (readme), and the owners of
  every other README/source file you touched (look up each file's nearest `package.json`; e.g.
  `packages/Rubrics/Engine`, `packages/MJServer`, the provider packages).
- [ ] Body: what changed (two prompts, Gemini Decision 2 first on `Default Decision`, which consumers
  ask which), the behaviour change for hosts with a Google credential, the `calibratedDecisionPromptName`
  param and that `decisionPromptName` no longer drives discovery or the note gate, the cost note (§1.5),
  and "Gemini Decision 2 has no calibrations yet; see the plan's Phase 2."
- [ ] `npm run check:changeset` → "bump levels are correct".

---

## 5. Verification (all of it goes in the PR description, with counts)

1. **Builds:** every changed package builds (`pnpm run build` in each).
2. **Unit tests:** every changed package's `pnpm test`, with pass/fail/skip counts:
   ai-core-plus, ai-engine-base, ng-conversations, ai-agents, ai-vector-dupe, testing-engine,
   integration-test-suite. Plus `MJServer` (`RunDecisionResolver.test.ts` must still say the server
   default is `Default Decision`).
3. **Repo gates:** `pnpm run check:guards`, `pnpm run check:standards`, `npm run check:changeset`.
4. **Metadata:** `mj sync validate` for `metadata/prompts` and `metadata-optional/integration-test`; the
   SQL in Task 2c on your private database.
5. **Integration tests, both tiers, headless, on your private database with MJAPI up**
   (`guides/INTEGRATION_TESTING_QUICKSTART.md`):
   ```bash
   pnpm run test:integration
   MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"
   ```
   and these bundles individually, once **without** any Google/OpenRouter key and once **with**
   `AI_VENDOR_API_KEY__GEMINIDECISION` set (the second run exercises the shared-driver fix):
   ```bash
   MJ_INTEGRATION_TEST=1 pnpm mj test run --name "IT172 - Gemini Decision 1 Decision Model"
   MJ_INTEGRATION_TEST=1 pnpm mj test run --name "<IT109 name>"   # systemone-kev
   MJ_INTEGRATION_TEST=1 pnpm mj test run --name "<IT110 name>"   # perplexity-decider
   MJ_INTEGRATION_TEST=1 pnpm mj test run --name "<IT121 name>"   # subq-mercury
   ```
   (Take each `--name` from the `Name` field of its JSON in `metadata-optional/integration-test/tests/integration/`.)
6. **End-to-end proof with a real Google key** (record results in the PR):
   - A `RunDecision` GraphQL call with no `PromptName` → `ModelName: "Gemini Decision 2"`,
     `ResolvedModel: "gemini-decision-2"`, and an `MJ: AI Prompt Runs` row priced at $0.10/1M input.
   - The same call with `PromptName: "Calibrated Decision"` → Jev (with an OpenRouter key) or LLM Decision.
   - In MJ Explorer, a two-agent conversation where the user changes topic: routing still switches
     agents (proves the calibrated path is intact). Check the server log has no "uncalibrated" line
     for conversation routing.
   - A `DecisionTaxonomyClassifier` run on an image or PDF with no `ModelName` → answered by Gemini Decision 2.
   - A Memory Manager run with the decision gate on → the gate's prompt run names `Calibrated Decision`
     and the log has no "uncalibrated gate model" warning.

---

## 6. Phase 2 (separate PR, after this one merges): calibrate Gemini Decision 2

Goal: give Gemini Decision 2 fits for every calibrated use, then bind it first on `Calibrated
Decision` too, so the whole platform runs on it. Do **not** start this inside the Phase 1 PR.

1. **Corpora** (all outside the repo; every rig refuses `--out` inside a git tree):
   - conversation routing: private corpus (`corpus.jsonl` SHA-256 `08dd187af4318a93…`, `labels.jsonl`
     `625d1df9b1428809…`). Get it from its owner; there is no generator.
   - agent discovery: `npx tsx packages/TestingFramework/integration-test-suite/rigs/generate-discovery-corpus.ts --out <dir>`
   - memory note gate: `npx tsx .../rigs/generate-memory-note-corpus.ts --out <dir> --scenarios 60`
   - duplicate detection: `npx tsx .../rigs/generate-dupe-corpus.ts --entity "MJ: Actions" --fields Name,Description --out <dir>`
2. **Runs pinned to Gemini Decision 2** (`AI_VENDOR_API_KEY__GEMINIDECISION` set):
   - routing and discovery: copy `metadata-optional/decision-eval/matrix/example.json` outside the repo,
     set the cell's `modelId` to `009FCACF-4C98-4B8E-AE54-6CFB7B5C0D58`, run
     `rigs/generate-decision-eval-suite.ts` (`--decision agent-discovery` for discovery), `mj sync push`
     the generated tests, `mj test suite --name "<suite>"`, then `rigs/decision-eval-scorecard.ts`.
   - memory: `rigs/memory-note-gate-measurement.ts --corpus <dir> --out <dir> --decision-model "Gemini Decision 2"`
   - dupe: `rigs/dupe-check-measurement.ts --entity "MJ: Actions" --corpus <dir> --out <dir> --decision-model "Gemini Decision 2"`
3. **Fit:** `npx tsx packages/TestingFramework/integration-test-suite/rigs/fit-decision-calibration.ts --out <dir> --points <points.jsonl> --target-prior conversation-routing=0.9 --corpus-label "<corpus + hash>"`.
   Use `--labels` only for `continues`, `agent`, `anyApplies`; build a `--points` file for `note` and
   `duplicate` (their answers are keyed per item, so `--labels` would write the wrong `Question`).
   Every entry's `ResolvedModel` must be `gemini-decision-2`.
4. **Ship:** paste the entries into a new `Calibrations` array on the Gemini Decision 2 record; extend
   `DecisionCalibrationSeed.test.ts`; bind Gemini Decision 2 / Google at Priority 20 on `Calibrated
   Decision`; flip test 6 in `DecisionPromptBindings.test.ts` and let test 5 prove the fits exist;
   update the Gemini Decision 2 description; `minor` changeset.
5. Only after every calibrated use has a Gemini Decision 2 fit should anyone consider retiring
   `Calibrated Decision`. Until then it stays.

## 7. Out of scope

- An OpenRouter route for Gemini Decision 2 (no confirmed OpenRouter ID).
- Retiring or deactivating Gemini Decision 1.
- Fits for the uses that have none for any model (realtime moderator, tag match, restricted-field,
  CodeGen smart fields, rubric, memory dedupe/contradiction).
- Any change to the candidate algorithm, failover, or credential resolution.
- PostgreSQL migrations (none: this is metadata JSON only).

## 8. Rollback

Metadata-only behaviour switch: delete the Gemini Decision 2 row from `Default Decision`
(`0EEEDF8F-254F-440C-9F8B-84E604DFCABF`) or set its `Status` to `Inactive`, and `Default Decision` is
back to Jev then LLM Decision. The calibrated consumers are unaffected either way, because they ask
`Calibrated Decision`.
