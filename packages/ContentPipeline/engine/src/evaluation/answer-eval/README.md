# Canon Per-Graph Answer Evaluation Harness (`@memberjunction/content-pipeline`)

Server-side evaluation harness for measuring whether **Canon ON** (`Get Graph Context`) improves answer accuracy and completeness over **Canon OFF** across real MJ-seeded semantic graphs (**D34 / D35 / Slice 0.6**).

## Live-Model Evaluation Protocol (`IT197` — `Integration Tests — Live Model`)

1. **Real Execution Path**:
   - **Canon-ON**: Calls the real `Get Graph Context` action (`ActionEngineServer.Instance.RunAction`) against the live MJ database for the target graph (`MJ Canon` or `Library Knowledge`), then passes the returned `PromptText` plus the question to a live answering LLM.
   - **Canon-OFF**: Sends the identical question to the exact same answering LLM with NO `Get Graph Context` output.
2. **Real Seeded Graphs (`SEEDED_GRAPHS_LIVE_EVAL_CORPUS`)**:
   - **`MJ Canon`** (`5AF84BF8-84A5-4D38-B6B3-1FC6CFF64A44`): 6 schema/metadata questions over MemberJunction's own entities projected live by `EntityMetadataEdgeProvider`.
   - **`Library Knowledge`** (`F38FAED7-250E-4A27-ABD5-70A633FA063A`): 4 questions targeting `Library Knowledge`, recording the honest Wave 0 baseline floor before document ingestion populates it.
3. **Cross-Family Both-Order Pairwise Judging (`LiveModelPairwiseJudge` / D34)**:
   - Uses a strictly different judge model family (`AssertDistinctJudgeModel`) than the answering model.
   - Presents each `(Canon-ON, Canon-OFF)` pair twice — forward (`A=Canon-ON, B=Canon-OFF`) and reversed (`A=Canon-OFF, B=Canon-ON`).
   - Only order-consistent verdicts count as `canon-win` or `canon-loss`; conflicting orders are neutralized to `tie` with `PositionBiasDetected: true`.
4. **Baseline Persistence**:
   - Live-model baseline results are recorded per graph in [`plans/complete/canon/canon-wave0-answer-eval-baseline.json`](../../../../../../plans/complete/canon/canon-wave0-answer-eval-baseline.json).

## Deterministic Fixture Unit Tests (Harness Mechanics Only)

`DeterministicFixtureAnswerDriver` and the 24 synthetic fixture questions in `src/__tests__/evaluation/answer-eval/fixtures/` are **unit tests of the harness** (rubric normalization, ambiguity gates, user-correction ingestion, and lift delta math) — **not** a Wave 0 answer baseline.

```bash
cd packages/ContentPipeline/engine
pnpm run build
pnpm vitest run src/__tests__/evaluation/answer-eval/
```
