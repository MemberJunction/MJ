# Canon Per-Graph Answer Evaluation Harness (`@memberjunction/core-entities`)

Deterministic evaluation harness and Wave 0 baseline for measuring whether **Canon ON** improves answer accuracy, completeness, grounding citations, and ambiguity handling over **Canon OFF** across individual semantic graphs (**D35 / Slice 0.6**).

## Architecture

```mermaid
flowchart LR
    CORPUS["Per-Graph Answer Eval Sets<br/>(canon-answer-eval/v1)"] --> HARNESS["AnswerEvalHarness"]
    HARNESS -->|"CI Tier (zero-flake)"| DET["DeterministicFixtureAnswerDriver"]
    HARNESS -->|"Weekly Live Tier (opt-in)"| LIVE["LiveModelWeeklyAnswerDriver"]
    DET -->|"CanonContextProvider (optional)"| CANON["CanonGraphEngine.RenderCanonDocument"]
    LIVE -->|"Canon ON vs Canon OFF"| ADAPTER["LiveModelAnswerAdapter"]
    DET -->|"AnswerCandidate (ON + OFF)"| SCORER["ScoreQuestionPair<br/>(Shared Deterministic Rubric)"]
    LIVE -->|"AnswerCandidate (ON + OFF)"| SCORER
    SCORER --> REPORT["AnswerEvalRunReport<br/>(Per-Graph + Overall Lift Delta)"]
    REPORT --> DIFF["CompareAnswerEvalAgainstBaseline<br/>(vs canon-wave0-answer-eval-baseline.json)"]
    CORR["User Answer Correction"] -->|"AddUserCorrectionCase"| CORPUS
```

## Schema (`canon-answer-eval/v1`) & Shared Rubric

Every fixed evaluation set (`PerGraphAnswerEvalSet`), execution report (`AnswerEvalRunReport`), and Wave 0 baseline (`Wave0AnswerEvalBaselineSnapshot`) shares the `canon-answer-eval/v1` contract defined in [`AnswerEvalTypes.ts`](./AnswerEvalTypes.ts).

1. **Text & Number Normalization (`NormalizeAnswerText`)**:
   - Strips thousands-separator commas inside numbers (`$25,000` -> `25000`), expands `&` to `and`, normalizes punctuation to spaces, lowercases, and enforces token-boundary phrase matching (`ContainsNormalizedPhrase`) to eliminate substring false positives.
2. **Required Facts & Forbidden Phrases**:
   - Each `AnswerFactExpectation` lists `RequiredPhrases` (any normalized alias satisfies the fact) and optional `ForbiddenPhrases` (stale or incorrect assertions penalized in `Accuracy` and flagged in `ForbiddenHits`).
3. **Citation Recall**:
   - Checks `Candidate.CitedIDs` and `Candidate.CitedLabels` (normalized) against `RequiredCitations` and `CitationAliases`.
4. **Ambiguity Handling (`ExpectedAmbiguity`)**:
   - `unambiguous`: expects `AmbiguityStatus === 'answered'`.
   - `ambiguous-clarify`: expects `AmbiguityStatus === 'clarified'` and awards full credit when `ExpectedClarificationCandidates` are surfaced (`CLARIFICATION_BASE_CREDIT = 0.5` partial credit if clarified without naming candidates).
   - `no-match-abstain`: expects `AmbiguityStatus === 'abstained'` (hallucinated answers score `0`).
5. **Completeness, Accuracy & Pass Gate**:
   - Unambiguous `Completeness = 0.7 * FactRecall + 0.3 * CitationRecall` (or `FactRecall` when no citations are required); `Accuracy` gates on `AmbiguityMatched` and penalizes `ForbiddenHits`.
   - Default pass thresholds: `PassAccuracyThreshold = 0.8`, `PassCompletenessThreshold = 0.75`, `AmbiguityMatched = true`, `ForbiddenHits.length === 0`.

## Dual Execution Tiers

### 1. Deterministic CI Tier (`DeterministicFixtureAnswerDriver`)
- Runs offline in PR CI with **zero external LLM calls** and **zero skipped cases**.
- Evaluates identical questions in `canon-on` and `canon-off` modes from per-question `FixtureResponses` (or `ResponseOverrides`), optionally invoking a `CanonContextProvider` (e.g., `CanonGraphEngine.Instance.RenderCanonDocument`) to exercise real graph traversal and RLS/FLS policies.
- Fails closed with `MissingFixtureResponseError` if any question lacks fixture outputs.

### 2. Weekly Live-Model Tier (`LiveModelWeeklyAnswerDriver`)
- Wraps a pluggable typed `LiveModelAnswerAdapter` for scheduled weekly runs.
- **Fail-Closed Gating**: Throws `LiveModelTierDisabledError` unless `Enabled: true` AND `WeeklyTierOptIn: 'WEEKLY_LIVE_MODEL_CONFIRMED'`.
- **Cost & Quota Controls**:
  - `MaxConcurrency` (default `2`)
  - `MaxQuestionsPerRun` (default `50`, checked before any invocation)
  - `MaxEstimatedTokensPerRun` (checked cumulatively across `canon-on` + `canon-off` calls)
  - `MaxRetries` (default `2`) with exponential backoff (`RetryBaseDelayMs`, injectable `DelayFn`)
- Throws `LiveModelInvocationError` if either the `canon-on` or `canon-off` half fails past `MaxRetries`.

## Appending User Corrections (`AddUserCorrectionCase`)

- `AddUserCorrectionCase(evalSet, correction)` is a pure transformation that validates inputs, deduplicates on normalized `QuestionText`, assigns a deterministic canonical `QuestionID`, records `UserCorrectionAuditMetadata`, and deterministically scaffolds `FixtureResponses` (`CanonOn` from `CanonicalAnswer`, `CanonOff` from `PriorWrongAgentAnswer`) so newly added regression cases run immediately in CI without missing-fixture failures.
- `AddUserCorrectionCaseToFile(filePath, correction, fileStore)` persists updates via an injectable `EvalSetFileStore`.

## Wave 0 Synthetic Fixture Baseline (`Canon-Wave0-AnswerEval-24`)

> **Provenance & Scope Notice**: The Wave 0 snapshot below is produced by `DeterministicFixtureAnswerDriver` over **synthetic, hand-authored deterministic fixtures** (`CorpusKind: "synthetic-fixture-unit-test"`, `DraftedByModel: "claude-opus-4-6"`, `SponsorSpotCheckStatus: "Pending"`, zero live LLM API calls). It verifies rubric scoring, ambiguity handling, and Canon-ON vs Canon-OFF lift mechanics in CI; it is **not** a live-model answer quality baseline. Live-model answer lift is measured via the opt-in `LiveModelWeeklyAnswerDriver` tier once enabled.

Evaluated across **24 questions** spanning **3 graphs** (8 questions per graph: 6 unambiguous domain/precedence questions, 1 `ambiguous-clarify` question, and 1 `no-match-abstain` question) and recorded in [`plans/canon-wave0-answer-eval-baseline.json`](../../../../../../plans/canon-wave0-answer-eval-baseline.json) and [`wave0-baseline.json`](./wave0-baseline.json):

| Graph | Domain | Qs | Canon-ON Acc | Canon-OFF Acc | Lift (Acc) | Canon-ON Pass | Canon-OFF Pass | W / L / T |
|---|---|---|---|---|---|---|---|---|
| **Enterprise Governance & Compliance** | Governance & Policy | 8 | **1.0000** | 0.0625 | **+0.9375** | **1.0000** (8/8) | 0.0000 (0/8) | 8 / 0 / 0 |
| **MJ Canon — Finance & Revenue** | Finance & Metrics | 8 | **0.8750** | 0.0625 | **+0.8125** | **0.8750** (7/8) | 0.0000 (0/8) | 7 / 0 / 1 |
| **Platform Architecture & Operations** | Products & Architecture | 8 | **1.0000** | 0.1042 | **+0.8958** | **1.0000** (8/8) | 0.0000 (0/8) | 8 / 0 / 0 |
| **Overall (All 3 Graphs)** | Multi-Domain | **24** | **0.9583** | **0.0764** | **+0.8819** | **0.9583** (23/24) | **0.0000** (0/24) | **23 / 0 / 1** |

- **Wave 0 Baseline Note**: `fin-q-006` (`Expansion MRR Efficiency`, `ConceptStatus: 'Proposed'`) intentionally models the default `IncludeProposed: false` boundary where unratified concepts are withheld until steward approval (`7/8` pass on Finance).

## Running & Comparing

```bash
cd packages/MJCoreEntities
pnpm run build
pnpm vitest run src/__tests__/graph/evaluation/answer-eval/
```

Import from `@memberjunction/core-entities/dist/graph/evaluation/answer-eval/index.js` (or relative subpath inside `packages/MJCoreEntities`).
