# Canon Factory Run Log

Execution and measurement log for the Canon Software Factory run ([MJ 7002](https://github.com/MemberJunction/MJ/pull/7002), branch `claude/magical-dijkstra-ypi0xf`), governed by [`plans/canon-factory-run.md`](canon-factory-run.md).

---

## Wave 0 — Foundation & Baselines

### Execution Summary (Slices `0.1`–`0.9` + Review Remediation)

All 9 Wave 0 slices were executed via the isolated Project 2 `bizapps-software-factory` instance (`SF_PROMPT_AUTH_MODE=cli-login`, `$0.00` direct paid API spend) against dedicated databases (`MJ_SF_Canon_20261128` / `MJ_SF_Canon_Clean_20261128` on SQL Server and `mj_sf_canon_pg_verify` on PostgreSQL).

| Slice | Scope | Model Spend | Wall-Clock | Remediation Rounds & Outcome | Re-Planned? | Schema Changes |
|---|---|---:|---:|---|---|---|
| **0.1** | Full Canon Schema (`V202611301600` SQL Server + PG via `pg-migrate-v2`, re-dated from `V202611281150` per Finding 136 and extended with D68 `'Rejected'` status) | `$0.00` (`cli-login`) | ~105m (incl. Round 2 D41/D42/D43 + Round 3 CodeGen convergence) | 4 rounds: (1) initial PG parity + CodeGen drift cleanup; (2) `mj-maintainer` Round 1 (`#4`, `#5`, `#6`): nullable `LearningCycleID`, 4 `ProposalType` + 5 `SamplerStrategy` values, `'Approved Canon'` trust-tier rename, `CK_AIAgentProposal_DistinctReviewerModel` (D33), `OPENJSON` guard, duplicate FK-prefix index removal; (3) `mj-maintainer` Round 2 (D41, D42, D43): added `GraphDecisionClass` (`MJ: Graph Decision Classes`), server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` on `GraphConcept` & `GraphEdge` (with `'Person'` backfill for existing `Approved` rows), `'Source Retraction'` on `CK_AIAgentProposal_SamplerStrategy`; (4) `mj-maintainer` Round 3–4 (`#35`, `#38` + D41 descriptions): on SQL Server DB `MJ_SF_Canon_Clean_20261128` (built from `origin/next` + Canon schema + `Title.IsNameField = 1` from `metadata/entities/.canon-learning-cycle-name-fields.json`), deleted the 4 `c10b4011..1004` rows, ran `MJ_CODEGEN_NO_AI=1 MJ_CODEGEN_SKIP_COMMANDS=1 node packages/MJCLI/bin/run.js codegen`, copied the 4 emitted `EntityField` blocks verbatim into the migration and mirrored those exact 4 UUIDs into the PG twin; stripped 89 unrelated non-Canon AI validators; added `GraphDecisionClass.DecisionClass` format (`<ProposalType>` or `<ProposalType>:<ConceptType>`) + `GraphDecisionClass.GraphID` descriptions. Passed. | No | `V202611301600` (7 new tables incl. `GraphDecisionClass`, altered columns incl. D42 approval stamps + D68 `'Rejected'` status, PG twin) |
| **0.2** | Metadata, D41 Autonomy Settings, Graph Permissions & `GraphPermissionProvider` | `$0.00` (`cli-login`) | ~50m | 2 review rounds: Round 1 (`#3`, `#7`, `#8`, `#9`, `#10`): removed `MJ: Graphs` UI `ReadRLSFilterID` binding (ships OFF until Wave 3), `SupportsDeny = true` + user-direct `None` deny precedence + `WellKnownUserSource`, stripped `"sync"` blocks; Round 2 (D41, `#15`, `#29`, Owners): removed `canon.autonomy.defaultMode`, all `canon.autonomy.class.*` keys, and `canon.memory.pendingNoteRoutingEnabled` (retaining 7 instance capability switches at `'false'`), removed `mj-core` from `.github/CODEOWNERS` Canon paths, logged errors in `GraphPermissionProvider.resolveSystemUser`. Passed. | No | None (metadata JSON only; **seeds permissions & enforces nothing yet — RLS activates in Wave 3**) |
| **0.3** | Concept/Edge Governance Inversion, D42 Approval Stamps & `GraphEvidenceRetractor` | `$0.00` (`cli-login`) | ~55m | 2 review rounds: Round 1 (`#11`, `#12`): included `Provisional` in governance guards, `CONCEPT_UNGOVERNED_EXCLUSIONS`, narrowed retractor edge filter to `SourcedFrom`/`Mentions` (`Status <> 'Proposed'`), threw on missing `Delete` permission; Round 2 (D42, D43, `#29`): implemented server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` stamping/clearing and client-mutation refusal on both `MJGraphConceptEntityServer` & `MJGraphEdgeEntityServer` (safe across double-`ValidateAsync` & `ReplayOnly`/`SkipAsyncValidation`), kept `Approved` Canon concepts on retraction per D43 while retracting orphaned Knowledge concepts, applied `LOWER(...)` only on PostgreSQL in `GraphEvidenceRetractor`. Passed. | No | None |
| **0.4** | Memory & Action Approval Hardening | `$0.00` (`cli-login`) | ~105m | 4 review rounds: Round 1–2 (`#13`–`#17`, `#27`, `#29`); Round 3 (`#30`–`#33`): rejected-origin skip + fail-closed `ResolveAuthoritativeExtractionOrigin`, `SourceConversationDetailID` validation, `failedRuns` in `allowedRunIds`, taint evaluated before `RevokeSameScopeMergeTargets` + tainted examples `Pending`, bounded 500-row fail-closed `MJActionEntityServer.readLastCodeAuthorUserId`, Pending TTL fallback, `AgentWakeTriggerService.ts` restored to `origin/next`; Round 4 (`#37`, `#39`): added `HasRequiredAuthoritativeScope` guard in both `createNoteRecords` and `createExampleRecords` skipping notes/examples when requested `agent`/`company`/`user` scope cannot be filled from authoritative origin (plus all-null global held `Pending` for all note types, with explicit zero-saved tests for all 3 cases), promoted `AUTHORSHIP_HISTORY_PAGE_SIZE`/`MAX_AUTHORSHIP_HISTORY_PAGES` constants and noted mid-scan offset-paging fail-closed safety in `MJActionEntityServer`. Passed. | No | None (`IRuntimeActionLimits` JSONType extended with `networkAccess`/`allowedNetworkHosts`) |
| **0.5** | Gold-Set Extraction Scorer & Wave 0 Real-Pipeline Baseline ([MJ 6997](https://github.com/MemberJunction/MJ/issues/6997)) | `$0.00` (`cli-login`) | ~80m | 3 review rounds: Round 1 (`#18`–`#21`): real 3-stage `SegmentStage -> TagStage -> GraphStage` runner + 10 real `guides/*.md` corpus + undirected `RelatedTo`/`SharesConceptWith`/`Same As`; Round 2 (`#18`, `#19`, `#20`): flipped `Describes`/`Measures`/`Implements` gold edges to MJ's artifact -> concept direction, stripped literal headings from gold `Synonyms`, one-to-one matching, exact baseline assertion in `IT196.CW5`; Round 3 (`#34`, `#19`): stopped `EquivalenceResolver.AddExtractedConcept` from unioning candidate `Synonyms` (eliminating tag-based collapse across distinct predicted concepts; `ScorerVersion 1.3.0`), counted all 195 predicted concepts & 150 predicted edges honestly, committed permanent 3-doc spot-check file `REAL_DOCS_GOLD_SPOT_CHECK.md`, and logged the `ManagedPromptConceptSynthesizer.ts:94,295` tag-in-synonyms defect for Slice 6.1. Passed. | Yes (added real 3-stage repo-doc baseline alongside synthetic synthesizer unit fixtures) | None |
| **0.6** | Per-Graph Live-Model Answer Evaluation Harness (D34, D35) | `< $0.10` (2 live `IT197` baseline captures) | ~80m | 3 review rounds: Round 1: deterministic rubric harness; Round 2 (`#1`, `#28`): moved `answer-eval` into `@memberjunction/content-pipeline`, implemented `LiveModelPairwiseJudge` (D34 cross-family + both orders), registered `IT197` (`canon-answer-eval-live.CAEL1`, `Sequence: 19`); Round 3 (`#36` + non-blocking): scoped `IT197` cleanup strictly to exact `ActionExecutionLog.ID` & `AuditLog.ID` rows created by the run (`#36`), expanded `MJ Canon` corpus to 10 questions (6 Canon + 4 long-standing MJ core entities so Canon can lose/tie as well as win), reported unpopulated `Library Knowledge` explicitly as `no-content-no-baseline`, persisted answer texts + token counts + `ExecutionPath`, made `ParsePairwiseJudgeJson` throw `PairwiseJudgeParseError` on missing scores/unknown winners, and fixed `.changeset/canon-wave0-answer-eval-harness.md`. Passed. | Yes (moved out of `core-entities` & captured real live-model baseline via `IT197`) | None |
| **0.7** | Canon Gap Alerts (`Get Graph Context`) | `$0.00` (`cli-login`) | ~35m | 2 review rounds: Round 1 (`#22`, `#23`): redacted audit candidate details to `{ RecordID, Score }`, capped logged question to 500 chars, bounded audit wait to 2000ms, added `ACCESS_DENIED` (`Resolution: 'NoAccess'`, 0 gap alerts); Round 2 (`#26`): fixed lowercase `parsed.candidates` assertion in `IT196.CW7` so `candidates.length >= 2` and exact `RecordID,Score`-only keys are enforced live. Passed. | No | None |
| **0.8** | Canon & Semantic Graphs Guide + Integration Test Suite (`IT196` & `IT197`) | `$0.00` (`cli-login`) | ~75m | 3 review rounds: Round 1 (`#1`, `#24`): migrated Wave 0 checks into `IT196` (`canon-wave0.checks.ts`), updated `guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md` + `guides/**` CI trigger; Round 2 (`#25`, `#26`): restored `origin/next`'s `test-harnesses/integration.mjs`, deleted all 6 orphaned world scripts, restored `IT196` `CW1`–`CW8`, added `IT197` `CAEL1`; Round 3 (`#36` + non-blocking): asserted `Graph: Approve Edges` refusal text on CW3 contributor edit, tested live approved-only SQL lookup query in CW6 alongside `IsExecutableAction`, used public `AIEngine.FindSimilarAgentNotes` (removing `as unknown as` casts), cleaned up CW1/CW2/CW6 `RecordChange` rows, and uppercased `.IT196`/`.IT197` primary-key UUIDs. Passed. | No | None |
| **0.9** | PostgreSQL Migration Rule Update (`D25`, `D26`) | `$0.00` (`cli-login`) | ~15m | Clean first pass; updated written migration rules to reflect `pg-migrate-v2` dual-platform requirement. Passed. | No | None |

### PostgreSQL Parity Work Picked Up from `next`

- During Wave 0 CI verification, `Integration (PostgreSQL, deterministic)` surfaced pre-existing PG parity gaps and `codegen-determinism.CD6` status. We restored `"codegen-determinism.CD6"` in `.github/integration-known-failures/postgresql.json` with the exact `CD1`–`CD5` reason text, verified `prune-pg-parity-gap --mode=gate` reports **0 gaps**, and ran full clean-DB PG apply (`222/222` migrations) + native PG CodeGen rebake (`mj migrate rebake --capture-only`) + live `IT196` (`8/8` passed on PostgreSQL).
- Running `IT196` live on PostgreSQL also caught and fixed a real case-sensitivity bug in `GraphEvidenceRetractor.ts` (`LOWER([SourceRecordID])` / `LOWER([TargetRecordID])` on `VARCHAR(450)` endpoints).

### Operational Notes (What Ships Switched Off vs. Active on Default Hosts)

- **Slice `0.2` (Graph Permissions & RLS)**: Seeds `MJ: Graph Permissions` (`MJ Canon` -> `UI` role `Read`) and registers `GraphPermissionProvider` (`SupportsDeny = true`), **and enforces nothing on `MJ: Graphs` reads yet**. `MJ: Graphs` UI `ReadRLSFilterID` ships `NULL`; RLS enforcement activates in Wave 3.
- **Slice `0.4` (What Turns On for Hosts with No Setting)**:
  - **Active by default (safety hardening)**: `MJActionEntityServer` resets `CodeApprovalStatus` to `'Pending'` on any `Code`/`UserPrompt`/`Type`/`RuntimeActionConfiguration` edit and refuses self-approval by the latest code-affecting `MJ: Record Changes` author (failing closed on query/JSON errors); `TestRuntimeAction` forces `networkAccess = false` on ephemeral inline actions; `RuntimeActionConfiguration` requires non-empty `allowedNetworkHosts` whenever `networkAccess === true`; `networkFetch` pins DNS, enforces allowlist, downgrades cross-origin 307/308 redirects to `GET` stripping body headers, and caps responses at 5 MiB; `MemoryManagerAgent` sources `UserID`/`CompanyID` strictly from authoritative server run/conversation ownership (for both notes and examples), verifies `SameNoteScope` on merge revocation, persists real `BaseAgent` `ctx.TaintedSources` into `AIAgentRun.Data.SecurityEnvelope`, and holds global `Constraint` notes and tainted-run extractions in `Pending` (7-day TTL).
  - **Switched OFF by default**: All 7 Wave 0 instance capability switches (`policyApprovalEnabled`, `aiReviewerApprovalEnabled`, `randomHoldoutEnabled`, `dreamingEnabled`, `harnessRefinerEnabled`, `contextResolverEnabled`, `retrospectiveProposalsEnabled` = `'false'`). Per-graph autonomy decision modes live in `MJ: Graph Decision Classes` (`GraphDecisionClass`, D41) and default to `'Review'`.

### Resolved Sponsor Rulings & Open Non-Blocking Follow-Ups

- **Resolved in Wave 0 Round 2–3 (per `mj-maintainer` `7254798637` & `7257050090`)**:
  1. **D41**: Per-graph autonomy modes moved to `GraphDecisionClass` (`MJ: Graph Decision Classes`); `canon.autonomy.defaultMode` and `canon.autonomy.class.*` removed from `ApplicationSetting`. `DecisionClass` format (`<ProposalType>` or `<ProposalType>:<ConceptType>`) and `GraphID` description documented on schema/entity metadata for Slice 5.3.
  2. **D42**: Added server-owned `ApprovalMode` (`'Person' | 'Policy' | 'AI Reviewer'`), `ApprovedByUserID`, and `ApprovedAt` columns to `GraphConcept` & `GraphEdge`, enforced by `MJGraphConceptEntityServer` & `MJGraphEdgeEntityServer`. **Existing `Policy` approval path**: `EntityGraphOverlayStore.UpsertConcept` / `EntityGraphOverlayStore.UpsertEdges` running inside `RunInGraphPipelineScope` when `GraphStage` creates new `Approved` concepts/edges under a non-`Canon` (`Knowledge`) graph's policy (`GraphType.DefaultEdgeStatus === 'Approved'` / `ConceptTaxonomyMode === 'auto-create'`) triggers `applyServerApprovalStamp()` to stamp `ApprovalMode = 'Policy'`, `ApprovedByUserID = NULL`, and `ApprovedAt = now`.
  3. **D43**: Added `'Source Retraction'` to `CK_AIAgentProposal_SamplerStrategy`; `GraphEvidenceRetractor` preserves `Approved` Canon concepts while retracting orphaned Knowledge concepts (Wave 4 creates the proposal).
  4. **Owners**: Removed `mj-core` from all Canon `.github/CODEOWNERS` entries (retaining `@mj-maintainer @mj-maintainer`).
- **Known pre-existing defects & deferred non-blocking items**:
  - **Known extraction defect on `next` (owned by Slice 6.1, surfaced in `#34`)**: `packages/ContentPipeline/engine/src/ManagedPromptConceptSynthesizer.ts:94,295` (`mergeSynonyms(cluster.AssociatedTags, …)`) writes document-level tags into every synthesized concept's `Synonyms`. Left unfixed in Wave 0 by design; the gold-set scorer (`1.3.0`) prevents candidate `Synonyms` from merging distinct predicted concepts, and Slice 6.1 will fix the synthesizer.
  - `#17` (Action code approval authorization): Add a dedicated named `MJ: Authorizations` check for `CodeApprovalStatus = 'Approved'` transitions (beyond distinct-user self-approval refusal) in the next governance slice.
  - `#17` (Memory Manager cache ownership): Confirm on-demand `Revoked`/`Archived` note read path and `AIEngine.Config(true)` refresh ownership in the Wave 2 memory slice.

---

### Slice 0.5: Gold-Set Extraction Baselines (`ScorerVersion = 1.3.0`)

#### 1. Wave 0 Real-Pipeline Baseline (`Canon-Wave0-RealDocs-10`, Corpus `1.1.0`)

Executed end-to-end through the **real 3-stage ContentPipeline** (`SegmentStage` `Structural` → `TagStage` `DeterministicMarkdownKeyword` → `GraphStage` `Deterministic`) over **10 real MJ repository guides** under `guides/*.md` across 5 domains (2 documents per domain). Gold `Describes`/`Measures`/`Implements` edges follow MJ's `Artifact -> Concept` direction, literal section headings/doc titles are stripped from gold `Synonyms`, and `GoldSetScorer` v1.3.0 uses strict one-to-one matching and **never merges distinct predicted concepts via candidate `Synonyms`** (`EquivalenceResolver.AddExtractedConcept`), counting all 195 predicted concepts and 150 predicted edges.

- **Provenance**: `DraftedByModel: "claude-opus-4-6 (distinct from Wave 0 deterministic Segment/Tag/Graph extractor)"`, `SponsorSpotCheckStatus: "Pending"`, `CorpusKind: "real-pipeline-corpus"`
- **Committed 3-Document Spot-Check Sample (`#19`)**: [`packages/ContentPipeline/engine/src/evaluation/gold-set/REAL_DOCS_GOLD_SPOT_CHECK.md`](../../../packages/ContentPipeline/engine/src/evaluation/gold-set/REAL_DOCS_GOLD_SPOT_CHECK.md) (`real-doc-01`, `real-doc-04`, `real-doc-07`)
- **Machine-Readable Snapshot**: [`packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-real-pipeline-baseline.json`](../../../packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-real-pipeline-baseline.json) (includes full `PredictedConcepts`, `PredictedEdges`, `CollisionCount`, and `EquivalenceCollisions` per document)

| Dimension | Averaging | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|---|
| **Concepts** | Micro | 1 | 194 | 32 | 33 | 195 | **0.0051** | **0.0303** | **0.0088** |
| **Concepts** | Macro | — | — | — | — | — | **0.0250** | **0.0333** | **0.0286** |
| **Edges** | Micro | 0 | 150 | 23 | 23 | 150 | **0.0000** | **0.0000** | **0.0000** |
| **Edges** | Macro | — | — | — | — | — | **0.0000** | **0.0000** | **0.0000** |

**Diagnostic Takeaways (Honest Wave 0 Floor Before Wave 1+ LLM Extraction)**:
1. **Heading over-fragmentation**: On real multi-section Markdown guides, `DeterministicConceptSynthesizer` mints **195** heading-derived concepts vs. 33 gold domain concepts (1 genuine concept match on `real-doc-03-ai-usage-cost-analytics`; `Micro Concept F1 = 0.0088`).
2. **Tag-in-synonyms product defect isolated (`#34`)**: With `EquivalenceResolver.AddExtractedConcept` refusing to union candidate `Synonyms`, `CollisionCount = 0` and zero spurious tag-merged matches occur (`ManagedPromptConceptSynthesizer.ts:94,295` logged above as a known defect owned by Slice 6.1).
3. **Zero semantic edge recall on raw prose**: **0** true-positive edges out of 23 gold edges across **150** predicted grounding edges (`Micro Edge F1 = 0.0000`), establishing an honest pre-LLM floor for Wave 1+ extractors.

#### 2. Rule-Based Synthesizer on Synthetic Fixtures (`Canon-Wave0-GoldSet-15`, Unit Test Only)

> **Scope Notice**: Measures **the rule-based synthesizer on synthetic fixtures** (`CorpusKind: "synthetic-fixture-unit-test"`, `DraftedByModel: "claude-opus-4-6 (synthetic fixture authoring)"`, `SponsorSpotCheckStatus: "Pending"`, pre-chunked inputs bypassing `Segment` and `Tag`). Retained as a deterministic unit-test suite for `ClusterContentIntoConceptSeeds`, `DeterministicConceptSynthesizer`, and `GoldSetScorer`; **not** an end-to-end extraction baseline.

- **Machine-Readable Snapshot**: [`packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-baseline.json`](../../../packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-baseline.json)

| Dimension (Synthetic Fixtures) | Averaging | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|---|
| **Concepts** | Micro | 31 | 13 | 29 | 60 | 44 | **0.7045** | **0.5167** | **0.5962** |
| **Concepts** | Macro | — | — | — | — | — | **0.7111** | **0.5167** | **0.5968** |
| **Edges** | Micro | 46 | 18 | 22 | 68 | 64 | **0.7188** | **0.6765** | **0.6970** |
| **Edges** | Macro | — | — | — | — | — | **0.7233** | **0.6789** | **0.6940** |

---

### Slice 0.6: Per-Graph Live-Model Answer Evaluation Baseline (`IT197`, D34/D35)

- **Suite & Runner**: `IT197 - Canon Live-Model Per-Graph Answer Evaluation` (`canon-answer-eval-live.CAEL1`, `Integration Tests — Live Model`, `RequiresLiveModel: true`), using the **real `Get Graph Context` action** (`ActionEngineServer.Instance.RunAction`) + real live answering LLM + strictly distinct non-answering judge LLM shown both answers in **both presentation orders** (`D34-cross-model-both-orders/v1`).
- **Execution Path**: `direct-llm-with-get-graph-context` — answers come from a direct LLM call with `Get Graph Context` output prepended (not a full agent loop; agent-path routing via `CanonContextResolver` arrives in Slice 4.3).
- **Models**: Answering = **`Gemini 2.5 Flash`** (`Google`, `gemini-2.5-flash`) | Judge = **`GPT-4o-mini`** (`OpenAI`, `gpt-4o-mini`).
- **Machine-Readable Snapshot**: [`plans/canon-wave0-answer-eval-baseline.json`](canon-wave0-answer-eval-baseline.json) (`Canon-Wave0-SeededGraphs-LiveEval` v1.1.0, captured `2026-11-29T15:33:19Z` with a neutral Canon-OFF system prompt that never mentions graph context; stores full `CanonOnAnswerText`, `CanonOffAnswerText`, `CanonOnTokens`, and `CanonOffTokens` per question for auditability; judge parse failures are recorded per-question without aborting the run).

| Graph | Questions | Context Matched | Wins / Losses / Ties | Order Consistent (Pos. Bias) | Canon-ON Acc / Comp | Canon-OFF Acc / Comp | Acc Lift / Comp Lift |
|---|---:|---:|---|---:|---|---|---|
| **`MJ Canon`** | 10 (6 Canon + 4 core MJ) | 10 / 10 | **7W / 2L / 1T** | 9 / 10 (1) | **0.7525 / 0.7150** | 0.3975 / 0.3900 | **+0.3550 / +0.3250** |
| **`Library Knowledge`** | — | — | *No content, no baseline* | — | — | — | — |

**Scope & Baseline Limitations (Recorded Alongside Wave 0 Numbers)**:
1. **Mixed question difficulty & neutral Canon-OFF prompt (`MJ Canon`)**: Six questions (`mj-canon-q-001`..`006`) ask about new Wave 0 Canon entities, while four questions (`mj-canon-q-007`..`010`) ask about long-standing core MJ entities (`MJ: Entities`, `MJ: Users`, `MJ: Actions`, `MJ: Entity Permissions`). With a neutral Canon-OFF prompt (`#39`), Canon-OFF scores **`0.3975` / `0.3900`** from prior model knowledge and produces **7 Canon wins, 2 Canon losses, and 1 position-bias tie**, verifying that the comparison can genuinely be lost as well as won.
2. **Unpopulated graph (`Library Knowledge`)**: Starts with 0 indexed MJ Docs documents/concepts in Wave 0; reported explicitly as `no-content-no-baseline` in `UnpopulatedGraphs` rather than scoring empty-graph ties. A real `Library Knowledge` baseline will be recorded once Wave 1+ populates it.
3. **Direct model call, not full agent run**: Wave 0 measures direct LLM calls with `Get Graph Context` output prepended (`ExecutionPath: "direct-llm-with-get-graph-context"`); agent-loop evaluation through `CanonContextResolver` arrives in Slice 4.3.
4. **Full answer auditability**: Each verdict in `plans/canon-wave0-answer-eval-baseline.json` records `CanonOnAnswerText`, `CanonOffAnswerText`, `CanonOnTokens`, and `CanonOffTokens`.
5. Deterministic unit-test fixtures for rubric/ambiguity/lift math live in `packages/ContentPipeline/engine/src/evaluation/answer-eval/` (moved out of browser-loaded `@memberjunction/core-entities`).

---

## Waves 1–8 — Execution & Measurement Log

Under Decision **D74** (`2026-12-01`), Waves 0, 1, and 1b landed together on [MJ 7002](https://github.com/MemberJunction/MJ/pull/7002), and Waves 2 through 8 landed wave by wave into `next` with merge commits (`--merge`) and dual-database SQL Server + PostgreSQL 16+ verification (with Wave 3 landing across [MJ 7115](https://github.com/MemberJunction/MJ/pull/7115) and [MJ 7132](https://github.com/MemberJunction/MJ/pull/7132), and the Waves 6–8 schema landing together in [MJ 7191](https://github.com/MemberJunction/MJ/pull/7191)). Note that `next` still carries **47 `KnownFailures`** in `.github/integration-known-failures/postgresql.json`, scheduled to be cleared in Slice 11 via `/pg-migrate`.

### Wave 1 & Wave 1b — Membership, Model-Driven Extraction & Vector Matching ([MJ 7002](https://github.com/MemberJunction/MJ/pull/7002))

- **Merged:** `2026-12-01` (`7a93932bba`, `--merge`)
- **Schema:** `V202611301600__v6.3.x__Canon_Full_Run_Schema.{sql,pg.sql}` (extended with D68 `'Rejected'` concept status on `2026-11-30`)
- **Slices Executed:**
  - **Wave 1 (`1.1`–`1.4`):** U1 `CanonState` read-model and member adapters across concepts, queries, views, notes, actions, skills, and components (D1, D52–D55); `Get Graph Context` multi-graph ambiguity handling (D52); `RunView` / server fingerprint recording without inventing approvers (D55); memory/action canonicalization guards (`IT198`–`IT200`). Reviewed clean at `42216d639` (`2026-11-30`).
  - **Wave 1b (`1b.1`–`1b.4`, plus Slice `6.1` moved into Wave 1b per D56):** Model-driven extraction via managed prompts (`Gemini 4 Neon` Strong / `Gemini 4 Hydrogen` Draft, D56–D59); per-source multi-graph fan-out (D60); mandatory Gemini Embedding 2 vector resolution by meaning (D14, D63–D65); multimodal diagram/audio/video extraction with Kokoro-regenerated audio fixture (D66, A10); D68 rejected-concept suppression; D69 human spot-audit request owned by `Canon Reviewer`; D71 PostgreSQL 16+ floor (`pg_input_is_valid`); D72/D73 prompt & scorer updates (`IT201`–`IT205`).
- **Remediation & Review:** 9 review rounds on Wave 1 (findings `41`–`81`) + 18 review rounds on Wave 1b (findings `82`–`229`; finding `214` stripped gold-fitted cue words and re-ran both tiers at ~$36).
- **Measurements Recorded:**
  - **Strong-tier gold-set recall (post-finding-214 clean prompt, `B6`):** Concepts **`25/46` (`0.54`)**, Edges **`11/24` (`0.46`)** vs. D50 targets `0.70` / `0.50` (**missed** — later waived in writing under **Q1**, `2026-12-06`).
  - **Draft-tier 5-run mean (`B6`):** Concepts **`0.452`** (down from `0.548` pre-D72), Edges **`0.342`** (up from `0.300`).
  - **Judged precision (D49, `B6`):** **`81/100` (`0.81`)** vs. `0.80` reported target (pending human audit `C2`).
  - **Vector matching (`B2`):** Merged 9 duplicate concepts with neutral recall impact.

### Wave 2 — Reach, Entity Indexes, Weighted Path Search & Graph Links ([MJ 7106](https://github.com/MemberJunction/MJ/pull/7106))

- **Merged:** `2026-12-01` (`2b60ec1f7c`, `--merge`)
- **Schema:** `V202612011300__v6.3.x__Canon_Wave2_Schema.{sql,pg.sql}` (added `EntityIndex`, `EntityIndexField` folding in [MJ 6932](https://github.com/MemberJunction/MJ/pull/6932), and `GraphLink` per D70)
- **Slices Executed:**
  - **2.1:** U2 derived edge providers and D22 derived `Tagged` edges (`IT206`).
  - **2.2:** Per-concept `AuthoritativeFor` and `AuthorityTierID` overrides (`IT207`, D17, A15).
  - **2.3:** Concept `EffectiveFrom`/`EffectiveTo` point-in-time filtering across `Get Graph Context`, search, and authority ranking (`IT208`, D16, A16).
  - **2.4:** `EntityIndex` / `EntityIndexField` metadata, `MJ Schema` graph, weighted path ranking (`tier → meaning → physical cost → hops`), and D45 active-only entity guard (`IT209`, A18–A19, A22).
  - **2.5:** `MJ: Graph Links` polymorphic FK (`EntityIDFieldName`), bidirectional lookup, cascade delete, and write gate (`IT210`, D70, A17, A20–A21).
- **Remediation & Review:** 18 review rounds (findings `230`–`349`, clean at `eeaed268f`). Surfaced non-Canon PostgreSQL FLS view omission (Finding `310` → tracked in [MJ 7154](https://github.com/MemberJunction/MJ/pull/7154), later fixed in [MJ 7228](https://github.com/MemberJunction/MJ/pull/7228)). Companion type fix [MJ 7119](https://github.com/MemberJunction/MJ/pull/7119) merged on `next`.

### Wave 3 — Access Control, Unified Visibility & Per-Graph Permissions ([MJ 7115](https://github.com/MemberJunction/MJ/pull/7115) & [MJ 7132](https://github.com/MemberJunction/MJ/pull/7132))

- **Merged:** `2026-12-01` (`83c8554992`, `--merge`, green CI on `9d2353a90`) + follow-up [MJ 7132](https://github.com/MemberJunction/MJ/pull/7132) on `2026-12-02` (`f1c1334c8e`)
- **Schema:** None (tables landed in Wave 0)
- **Slices Executed:**
  - **3.1:** Core `ResolveVisibility` unified across search, graph provenance policies, and delegated document permissions (U3, D6, A25).
  - **3.2:** `MJ: Graph Permissions` activation (`Read`/`Use`/`Approve`, user-direct `None` deny override, `MJ: Graphs` & `MJ: Graph Edges` RLS filters, `PublishNonHumanApprovals` guard, D3–D4, D31, A26–A29, A31).
  - **3.3:** Concept read security hook on plain `RunView` (D7, A32), allow-list redaction across edges/search/concepts/Record Changes, batched `'Visibility Evaluation'` audit logs, and Frozen Tests `#1`–`#6` & `#10` (`IT211`, `W3A1`–`W3A5`).
  - **Follow-up `#7132` (Finding `427`):** Unforgeable server security predicate channel fixing PostgreSQL `DSLC14`; established standing merge rule **A37** (green CI + verified pass lines on both DBs).
- **Remediation & Review:** 4 review rounds on `#7115` (findings `350`–`399`) + `#7132`.
- **Measurements Recorded:** **0 visibility leaks** across Frozen Tests `#1`–`#6` & `#10` on both SQL Server and PostgreSQL.

### Wave 4 — Scope Graphs, Proposal Ledger, `CanonContextResolver` & Full-Size Answer Eval ([MJ 7123](https://github.com/MemberJunction/MJ/pull/7123))

- **Merged:** `2026-12-02` (`649f63cba1`, `--merge`, green CI on `36bdba37a` under A37)
- **Schema:** `V202612020415__v6.3.x__Canon_Wave4_Proposal_ApprovalRequest_Unique.{sql,pg.sql}` (filtered unique index `UX_AIAgentLearningCycleProposal_ApprovalRequestID`)
- **Slices Executed:**
  - **4.1:** `MJ: Search Scope Graphs` governed graph lane, empty-scope isolation, legacy fallback marker, and `ExplainScope` (`IT212`, D8, A33).
  - **4.2:** Proposal ledger, Frozen Test `#8`, non-waking settlement, and D43 source-retraction proposals (`IT213`, D12, A34–A36, A38, A41–A43).
  - **4.3:** Unified `CanonContextResolver`, Frozen Test `#7`, D11/D13/D37/D44/D47/D63/D64, `MJ: AI Agent Context Items` traces, and real `BaseAgent` route (`IT214`, D9–D10).
  - **4.4:** Full-size D51 live answer evaluation (60 questions across `MJ Canon` and a second populated demonstration graph).
  - **4.5:** Agent instance instructions, persona precedence, and owner-first conflict routing (`IT215`, D62, A40). Also tightened saved-query Record Changes re-read rebuild (`A39`).
- **Remediation & Review:** 14 review rounds (findings `400`–`576`). Model spend ~$6.67 vs. $6.00 approved ceiling (`B9`, disclosed).
- **Measurements Recorded (`eval-report-v3.json`, `B7`):**
  - **Canon-ON Accuracy:** **`0.7675`** vs. `0.85` D50 target (**missed** — later waived under **Q1**); Canon-OFF `0.29`.
  - **Canon-ON Wins / Losses:** **`33/60` (`55%`)** wins vs. `80%` target (**missed** — waived under **Q1**); **`1/60` (`1.7%`)** losses vs. `<= 10%` target (**met**).
  - **Visibility leaks (Frozen `#7`–`#8`):** **`0`** (**met**).

### Wave 5 — Promotion, Blind Reviews, Provisional Expiry, Replay & Contradictions ([MJ 7167](https://github.com/MemberJunction/MJ/pull/7167))

- **Merged:** `2026-12-04` (`fe9252100b`, `--merge`, green dual-DB CI)
- **Schema:** `V202612040915__v6.3.x__Canon_Wave5_BlindSample_And_ProvisionalExpiry.{sql,pg.sql}` (added server-only `AIAgentProposalBlindReview` + `AIReviewAttemptCount`/`AIReviewState`/`AIReviewLastError` + widened proposal CHECKs)
- **Slices Executed:**
  - **5.1–5.3:** Evidence ladder, AI Reviewer & review brief with D33 distinct-model enforcement, blind-sampled hidden verdicts (`A50`–`A52`), per-graph/per-class `GraphDecisionClass` autonomy routing (`Review` default), D32 hard floors, Provisional expiry & extension cap of 2 (`A54`/`A58`), and Frozen Tests `#9`–`#12` (`IT221`).
  - **5.4–5.6:** Stewards' review queue & fleet view (`D41`, `D67` lexical clustering `A53`), batch settlement, replay verification & random holdout (`D34`, `A64`–`A66`, `IT222`), and vector-narrowed contradiction sweep (`D37`, `D63`, `A67`, `A69`–`A71`, `IT223`, `IT224`).
- **Remediation & Review:** 29 remote Fable rounds (findings `577`–`1258`) + 2 local Fable 5.2 rounds (`ADV-1`–`ADV-4`). Companion PRs: [MJ 7201](https://github.com/MemberJunction/MJ/pull/7201) (core cost-race fix), [MJ 7154](https://github.com/MemberJunction/MJ/pull/7154) (PG FLS plan), [MJ 7222](https://github.com/MemberJunction/MJ/pull/7222).
- **Measurements Recorded:**
  - **Policy approval reversals:** **`0`** (all autonomy classes ship in `Review`; D32 hard floors enforced — **met**).
  - **Contradiction sweep (`B10`, `A70`):** Strong-tier run found `0/2` planted contradictions (hit `UnknownCost` after 93/500 pairs at `$1.375`; extraction had proposed both and sweep skipped existing edges). Scheduled contradiction sweep job shipped `Disabled`.

### Waves 6–8 Unified Schema ([MJ 7191](https://github.com/MemberJunction/MJ/pull/7191)) & PostgreSQL FLS View Fix ([MJ 7228](https://github.com/MemberJunction/MJ/pull/7228))

- **Merged:** `2026-12-05` (`2a30eaa9b5`, 41/41 CI green; `6edd7cb8c3`, 47/47 CI green)
- **Schema:**
  - `V202612041015__v6.3.x__Canon_Waves6_to_8_Schema.{sql,pg.sql}` — 6 evidence/scorecard/trigger tables (`GraphExtractionEvaluationRun`, `GraphExtractionEvaluationItem`, `GraphScorecardRun`, `GraphScorecardMeasure`, `GraphMetricTrigger`, `GraphMetricTriggerEvent`) + 2 D38 `GraphEdge` covering indexes (`A55`–`A63`, `A68`).
  - `V202612041030__v6.3.x__PG_Recreate_vwEntities_And_vwEntityFields_FLS.pg-only.sql` — restored FLS columns on PG `vwEntities`/`vwEntityFields`, regenerated PG CRUD sprocs, added cross-DB `IT226` (`fls-cross-db-enforcement`), closing Finding `310` / `#7154`.

### Wave 6 — Training & Learning ([MJ 7223](https://github.com/MemberJunction/MJ/pull/7223))

- **Merged:** `2026-12-05` (`f5af1ee5e5`, `--merge`, 44/44 CI green)
- **Slices Executed (`6.2`–`6.4`):** Concept profile synthesis (`D23`), learning cycles / dreaming / harness refiner / verification routing / in-flight memory search / D46 pre-action governing policy hook (all shipped switched off), and usage-driven `Measures` edge proposals (`IT225`).
- **Remediation & Review:** Converged via Local Fable 5.2 (`$0` cost). Post-merge audit (`C19(a)`) identified missing action/job entry points, managed prompts, cost caps, and D33 distinct-model checks — subsequently closed in **Post-Merge Slice 2 ([MJ 7350](https://github.com/MemberJunction/MJ/pull/7350))**.

### Wave 7 — Health, Scale & Demo Metadata ([MJ 7231](https://github.com/MemberJunction/MJ/pull/7231))

- **Merged:** `2026-12-05` (`53d08d9166`, `--merge`, 44/44 CI green)
- **Slices Executed (`7.1`–`7.4`):** U6 Canon scorecard service & scheduled job, extraction evaluation persistence helpers (`A55`–`A59`, `A62`–`A63`, `A68`), D47 synonyms comparison, D67 near-duplicate clustering, D36 retrospective proposals (shipped switched off), D38 lazy per-graph loading + 250k/2M in-memory load harness (`A74`), and D75 optional golden demo metadata under `metadata-optional/` with provenance guard (`IT227`).
- **Remediation & Review:** Converged via Local Fable 5.2 R2 `VERDICT: CLEAN` (`$0` cost). Post-merge audit (`C19(b),(c),(i),(j)`) identified unpersisted production extraction eval runs, unpopulated scorecard DB sources, word-only near-duplicate clustering, and in-memory-only D38 load testing — subsequently closed in **Post-Merge Slice 3 ([MJ 7357](https://github.com/MemberJunction/MJ/pull/7357))** and **Post-Merge Slice 7 ([MJ 7361](https://github.com/MemberJunction/MJ/pull/7361))**.

### Wave 8 — Importers, Metric Triggers & Skip Bridge ([MJ 7234](https://github.com/MemberJunction/MJ/pull/7234))

- **Merged:** `2026-12-05` (`3da83f874e`, `--merge`, 44/44 CI green)
- **Slices Executed (`8.1`–`8.4`):** `ICanonTaxonomyImporter`, W3C SKOS (JSON-LD & linear-scanned RDF/XML) importer, portable `MJ-Canon-Bundle` 1.0.0 export/import (`MJ 6811`), Apache Ossie `0.1.1` import-only importer (`D48`, dry-run by default), Canon metric threshold triggers + `Graph.AcknowledgeMetricTriggerEvent` Remote Operation (scheduled job `Disabled`, `A60`–`A61`, `A73`), and `BuildSkipCanonContextPayload` Skip bridge (`IT228`). Updated open D40 Skip PRs ([Skip-Client-Open-App#50](https://github.com/NorthstarOrg/Sample-Open-App/pull/50) & [Skip-Brain#677](https://github.com/NorthstarOrg/Sample-Brain/pull/677)).
- **Remediation & Review:** Converged via Local Fable 5.2 R3 `VERDICT: CLEAN` (`$0` cost). Post-merge audit (`C19(d),(e),(g),(h)`) identified unwired trigger dispatch/Metric enforcement and taxonomy authority/Provisional gaps — subsequently closed in **Post-Merge Slice 4 ([MJ 7298](https://github.com/MemberJunction/MJ/pull/7298))** and **Post-Merge Slice 5 ([MJ 7291](https://github.com/MemberJunction/MJ/pull/7291))**.

---

## Post-Merge Follow-Up Slices ([MJ 7254](https://github.com/MemberJunction/MJ/pull/7254), `2026-12-06` – `2026-12-08`)

| Slice | Scope | PR | Status | Key Outcome / Measurements |
|---|---|---|---|---|
| **Audit quick fixes** | Small fixes from `3a924cf504` audit | [#7253](https://github.com/MemberJunction/MJ/pull/7253) | Merged (`50f822ec93`) | Updated guide "Known Limits As Shipped" & quick fixes |
| **Slice 8** | Nightly PostgreSQL workflow lane | [#7280](https://github.com/MemberJunction/MJ/pull/7280) | Merged (`2a8be4cda4`) | Cloned `mj_pg_ci` for Step 5b idempotency; extended Step 6b parity; green `workflow_dispatch` (`47728725941`) |
| **Slice 1** | Settings parity & moved limits (`Q2`) | [#7267](https://github.com/MemberJunction/MJ/pull/7267) | Merged (`42d973fc40`) | Removed unused `canon.autonomy.*`, seeded all read `canon.*` keys, added `CanonSettingsParity.test.ts` |
| **Slice 5** | Taxonomy import authority & D61 (`Q3`/`Q4`) | [#7291](https://github.com/MemberJunction/MJ/pull/7291) | Merged (`babb1b1cbc`) | Ignored file tiers, capped unbacked imports at `Provisional` with 2-person ratification & `ClaimHash` dedup |
| **Slice 4** | Metric trigger breach dispatch & `Metric` guard (`Q7`) | [#7298](https://github.com/MemberJunction/MJ/pull/7298) | Merged (`b23ff9e58f`) | Enforced `Metric` concept type, dispatched `NotifyUserID`/`NotifyRoleID`/`ActionID` with graph-Read skip |
| **Fix PR (`PB8`/`PB18`)** | Eliminate redundant `ExplainEntity` / `GraphEngine` preload queries & graph-permission equivalence | [#7286](https://github.com/MemberJunction/MJ/pull/7286) | Merged (`d907396de5`) | Replaced preload RLS re-queries with graph-permission equivalence (`EntityReadRLSMatchesFilterOnly`, 7 Dec ruling) |
| **Fix PR (`IT223`)** | Bind GCR models, bounded concurrency, `UQ_GraphConcept` recovery & `IT223` grounding/teardown | [#7299](https://github.com/MemberJunction/MJ/pull/7299) | Merged (`56347d0bdd`) | Stabilized `IT223` live sweep (`MaxExecutionTimeMS: 600000`, `Draft` default per 7 Dec ruling) |
| **Fix PR (`IT56.PG3`)** | Record blocked upstream payload deletes & close empty-object bypass | [#7342](https://github.com/MemberJunction/MJ/pull/7342) | Merged (`4275a54f73`) | Fixed `IT56.PG3` upstream payload-delete audit & deferred array slot preservation |
| **Fix PR (`IT128.PB7`)** | Chain end-payload pointer step updates after in-flight source saves | [#7344](https://github.com/MemberJunction/MJ/pull/7344) | Merged (`42f214afee`) | Fixed SQL Server `IT128.PB7` async save race on `FindPayloadAtEndSource` |
| **Slice 2** | Wave 6 learning actions, managed prompts, cost caps & D33 (`Q6`) | [#7350](https://github.com/MemberJunction/MJ/pull/7350) | Merged (`37e646a15c`) | Added CoreActions + scheduled jobs (`Disabled`), managed prompts, fail-closed D33 & cost caps |
| **Slice 3** | Wave 7 evidence persistence, scorecard DB sources & D67 embeddings | [#7357](https://github.com/MemberJunction/MJ/pull/7357) | Merged (`dd44ce34e5`, `2026-12-08 03:54Z`) | Real `GraphExtractionEvaluationRun` persistence, `IT211` `MJ: Test Runs` visibility source, stored concept embeddings |
| **Slice 10** | Restrict `canon.*` `MJ: Application Settings` writes to Administrators | [#7360](https://github.com/MemberJunction/MJ/pull/7360) | Merged (`100b75acb9`) | Application-layer RLS filter (`databaseProviderBase.ts`) + `DeleteOptionsInput.SanitizeFromWire` + `W3A6` in `IT211` (`Developer`, Integration API key, Admin); `#7331` tracks permission-defining record writes |
| **Slice 7** | Real-DB 250k/2M scale optimization, Q1 re-measurement & Citation Share | [#7361](https://github.com/MemberJunction/MJ/pull/7361) | Merged (`7a7fd969f0`) | Keyset paging + live per-provider visibility optimization (`1408` re-measured): PG 16 `18.98s`/`102.65ms`/`52.33ms`, SQL Server 2022 `16.09s`/`118.74ms`/`123.86ms` (`B11`); smaller 10-Q/1-graph/1-Draft-run pass (`B12`): Draft recall `0.5217/0.3750`, `IT197` `0.8050` acc / `60%` wins / **`20%` losses MISSED vs. `<= 10%`** (`1400`, pending sponsor waiver/hold); programmatic Citation Share `80.0%` per-answer (`44.44%` `Cited/(Injected+Cited)`) / `0%` unapproved (`B13`) |
| **Fix PR (`W8_2`)** | Repair `canon-wave8-importers-triggers-skip.W8_2` regression on `next` since `#7329` (`1406`) | [#7372](https://github.com/MemberJunction/MJ/pull/7372) | Merged (`cd41f887ae`) | Fixes `W8_2` failure introduced on `next` by `#7329` |
| **Slice 6** | Contradiction verdict table & `Load` guards (`Q5`) | [#7297](https://github.com/MemberJunction/MJ/pull/7297) | Open / Review & CI | Persists contradiction verdicts keyed by graph/pair/fingerprints & closes `Load(ID)` bypasses on 7 Canon/security server subclasses |
| **Companion fix/perf PRs** | `PB18` paired calibration gate, `BettyAction` barrel/manifests, metadata snapshot perf | [#7375](https://github.com/MemberJunction/MJ/pull/7375), [#7377](https://github.com/MemberJunction/MJ/pull/7377), [#7382](https://github.com/MemberJunction/MJ/pull/7382) | Open / Review & CI | `#7375` gates `PB18` aggregates on same-run paired calibration; `#7377` restores `BettyAction` export & manifests; `#7382` halves metadata snapshot size & skips redundant RLS/query validation |
| **Slice 9** | Paperwork (`canon-master-plan`, run log, run status, `A44`–`A74`, PG 16 docs) | [#7383](https://github.com/MemberJunction/MJ/pull/7383) (replaces auto-closed [#7362](https://github.com/MemberJunction/MJ/pull/7362)) | Open (Ready / CI) | Brings all Canon plans & active v6 PG 16+ docs (`C5`) up to date directly against `next` |
| **Slice 9b / 11** | Non-Canon `Load` bypasses (`9b`), PG known-failures clearout (`11`) | Pending | Pending | Scheduled after preceding slices merge (Slice 11 clears the 47 `KnownFailures` in `.github/integration-known-failures/postgresql.json` via `/pg-migrate` last) |
