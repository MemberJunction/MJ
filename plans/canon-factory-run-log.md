# Canon Factory Run Log

Execution and measurement log for the Canon Software Factory run ([MJ 7002](https://github.com/MemberJunction/MJ/pull/7002), branch `claude/magical-dijkstra-ypi0xf`), governed by [`plans/canon-factory-run.md`](canon-factory-run.md).

---

## Wave 0 — Foundation & Baselines

### Execution Summary (Slices `0.1`–`0.9` + Review Remediation)

All 9 Wave 0 slices were executed via the isolated Project 2 `bizapps-software-factory` instance (`SF_PROMPT_AUTH_MODE=cli-login`, `$0.00` direct paid API spend) against dedicated databases (`MJ_SF_Canon_20261128` / `MJ_SF_Canon_Clean_20261128` on SQL Server and `mj_sf_canon_pg_verify` on PostgreSQL).

| Slice | Scope | Model Spend | Wall-Clock | Remediation Rounds & Outcome | Re-Planned? | Schema Changes |
|---|---|---:|---:|---|---|---|
| **0.1** | Full Canon Schema (`V202611281150` SQL Server + PG via `pg-migrate-v2`) | `$0.00` (`cli-login`) | ~95m (incl. Round 2 D41/D42/D43 + PG rebake) | 3 rounds: (1) initial PG parity + CodeGen drift cleanup; (2) `AN-BC` Round 1 (`#4`, `#5`, `#6`): nullable `LearningCycleID`, 4 `ProposalType` + 5 `SamplerStrategy` values, `'Approved Canon'` trust-tier rename, `CK_AIAgentProposal_DistinctReviewerModel` (D33), `OPENJSON` guard, duplicate FK-prefix index removal; (3) `AN-BC` Round 2 (D41, D42, D43): added `GraphDecisionClass` (`MJ: Graph Decision Classes`), added server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` on `GraphConcept` & `GraphEdge` (with `'Person'` backfill for existing `Approved` rows), added `'Source Retraction'` to `CK_AIAgentProposal_SamplerStrategy`, re-ran `mj sync push --include=entities` + `mj codegen` (zero dropped JSONType interfaces), AST-transpiled + rebaked `.pg.sql` (`E(M)=19`), clean dual-DB apply (`210/210` SQL Server, `222/222` PostgreSQL). Passed. | No | `V202611281150` (7 new tables incl. `GraphDecisionClass`, altered columns incl. D42 approval stamps, PG twin) |
| **0.2** | Metadata, D41 Autonomy Settings, Graph Permissions & `GraphPermissionProvider` | `$0.00` (`cli-login`) | ~50m | 2 review rounds: Round 1 (`#3`, `#7`, `#8`, `#9`, `#10`): removed `MJ: Graphs` UI `ReadRLSFilterID` binding (ships OFF until Wave 3), `SupportsDeny = true` + user-direct `None` deny precedence + `WellKnownUserSource`, stripped `"sync"` blocks; Round 2 (D41, `#15`, `#29`, Owners): removed `canon.autonomy.defaultMode`, all `canon.autonomy.class.*` keys, and `canon.memory.pendingNoteRoutingEnabled` (retaining 7 instance capability switches at `'false'`), removed `@cmbrock-BC` from `.github/CODEOWNERS` Canon paths, logged errors in `GraphPermissionProvider.resolveSystemUser`. Passed. | No | None (metadata JSON only; **seeds permissions & enforces nothing yet — RLS activates in Wave 3**) |
| **0.3** | Concept/Edge Governance Inversion, D42 Approval Stamps & `GraphEvidenceRetractor` | `$0.00` (`cli-login`) | ~55m | 2 review rounds: Round 1 (`#11`, `#12`): included `Provisional` in governance guards, `CONCEPT_UNGOVERNED_EXCLUSIONS`, narrowed retractor edge filter to `SourcedFrom`/`Mentions` (`Status <> 'Proposed'`), threw on missing `Delete` permission; Round 2 (D42, D43, `#29`): implemented server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` stamping/clearing and client-mutation refusal on both `MJGraphConceptEntityServer` & `MJGraphEdgeEntityServer` (safe across double-`ValidateAsync` & `ReplayOnly`/`SkipAsyncValidation`), kept `Approved` Canon concepts on retraction per D43 while retracting orphaned Knowledge concepts, applied `LOWER(...)` only on PostgreSQL in `GraphEvidenceRetractor`. Passed. | No | None |
| **0.4** | Memory & Action Approval Hardening | `$0.00` (`cli-login`) | ~80m | 2 review rounds: Round 1 (`#13`–`#17`): server-sourced `UserID`/`CompanyID`, `SameNoteScope` on merge revocation, tainted-run/global-constraint `Pending` hold + 7-day TTL, `RuntimeActionConfiguration` approval reset, DNS-pinned + allowlist-required + 5 MiB capped sandbox fetch; Round 2 (`#13`, `#14`, `#15`, `#27`, `#29`): rejected model-emitted origin/out-of-set IDs & validated UUIDs for both notes and examples (`#13`), persisted real `BaseAgent` `ctx.TaintedSources` into `AIAgentRun.Data.SecurityEnvelope` via `AgentRunFinalizationHelper` & removed dead `TAINTED_CONVERSATION_ROLES` (`#14`), removed dormant `routePendingNotes` / `HasNoWakeOnResolution` / wake-suppression readers (`#15`), made `MJActionEntityServer.readLastCodeAuthorUserId` fail closed and scan up to 50 `RecordChange` rows filtering to code-affecting fields only (`#27`), downgraded cross-origin 307/308 redirects to `GET` stripping body headers (`#29`). Passed. | No | None (`IRuntimeActionLimits` JSONType extended with `networkAccess`/`allowedNetworkHosts`) |
| **0.5** | Gold-Set Extraction Scorer & Wave 0 Real-Pipeline Baseline ([MJ 6997](https://github.com/MemberJunction/MJ/issues/6997)) | `$0.00` (`cli-login`) | ~70m | 2 review rounds: Round 1 (`#18`–`#21`): real 3-stage `SegmentStage -> TagStage -> GraphStage` runner + 10 real `guides/*.md` corpus + `wave0-real-pipeline-baseline.json` + undirected `RelatedTo`/`SharesConceptWith`/`Same As`; Round 2 (`#18`, `#19`, `#20`, `#29`): flipped `Describes`/`Measures`/`Implements` gold edges to MJ's artifact -> concept direction, stripped literal headings/doc titles from gold `Synonyms`, replaced whole-doc collision zeroing with one-to-one matching (`GoldSetScorer` v1.2.0), persisted full `PredictedConcepts`/`PredictedEdges`/`CollisionCount`/`EquivalenceCollisions` in baseline JSON, fixed README/baseline count parity (`61` concepts / `40` edges / `1` collision). Passed. | Yes (added real 3-stage repo-doc baseline alongside synthetic synthesizer unit fixtures) | None |
| **0.6** | Per-Graph Live-Model Answer Evaluation Harness (D34, D35) | `< $0.05` (1 live `IT197` baseline capture) | ~65m | 2 review rounds: Round 1: deterministic rubric harness; Round 2 (`#1`, `#28`): moved `answer-eval` out of browser-loaded `@memberjunction/core-entities` into `@memberjunction/content-pipeline` (zero `./dist/*` imports, zero Node `fs` in core-entities), implemented real `LiveModelPairwiseJudge` (D34 cross-family distinct-model + both-orders judging), registered `IT197` (`canon-answer-eval-live.CAEL1`) in `Integration Tests — Live Model` (`Sequence: 19`), and captured real Wave 0 baseline (`Gemini 2.5 Flash` judged by `GPT-4o-mini` in both orders) on seeded `MJ Canon` & `Library Knowledge`. Passed. | Yes (moved out of `core-entities` & captured real live-model baseline via `IT197`) | None |
| **0.7** | Canon Gap Alerts (`Get Graph Context`) | `$0.00` (`cli-login`) | ~35m | 2 review rounds: Round 1 (`#22`, `#23`): redacted audit candidate details to `{ RecordID, Score }`, capped logged question to 500 chars, bounded audit wait to 2000ms, added `ACCESS_DENIED` (`Resolution: 'NoAccess'`, 0 gap alerts); Round 2 (`#26`): fixed lowercase `parsed.candidates` assertion in `IT196.CW7` so `candidates.length >= 2` and exact `RecordID,Score`-only keys are enforced live. Passed. | No | None |
| **0.8** | Canon & Semantic Graphs Guide + Integration Test Suite (`IT196` & `IT197`) | `$0.00` (`cli-login`) | ~65m | 2 review rounds: Round 1 (`#1`, `#24`): migrated Wave 0 checks into `IT196` (`canon-wave0.checks.ts`), updated `guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md` + `guides/**` CI trigger; Round 2 (`#25`, `#26`): restored `origin/next`'s `test-harnesses/integration.mjs`, deleted all 6 orphaned `packages/IntegrationTests/world/canon-wave0*.mjs` scripts, restored every dropped check into `IT196` (`CW1`–`CW8`, proven 8/8 on both SQL Server and PostgreSQL), added `IT197` (`CAEL1`), fixed `qTable` schema quoting & `runCleanups` rethrow + `RecordChange`/`ActionExecutionLog` cleanup. Passed. | No | None |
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

- **Resolved in Wave 0 Round 2 (per `AN-BC` `7254798637`)**:
  1. **D41**: Per-graph autonomy modes moved to `GraphDecisionClass` (`MJ: Graph Decision Classes`); `canon.autonomy.defaultMode` and `canon.autonomy.class.*` removed from `ApplicationSetting`.
  2. **D42**: Added server-owned `ApprovalMode` (`'Person' | 'Policy' | 'AIReview' | 'Autonomous'`), `ApprovedByUserID`, and `ApprovedAt` columns to `GraphConcept` & `GraphEdge`, enforced by `MJGraphConceptEntityServer` & `MJGraphEdgeEntityServer`.
  3. **D43**: Added `'Source Retraction'` to `CK_AIAgentProposal_SamplerStrategy`; `GraphEvidenceRetractor` preserves `Approved` Canon concepts while retracting orphaned Knowledge concepts (Wave 4 creates the proposal).
  4. **Owners**: Removed `@cmbrock-BC` from all Canon `.github/CODEOWNERS` entries (retaining `@AN-BC @jordanfanapour`).
- **Deferred non-blocking items from `AN-BC` reviews**:
  - `#17` (Action code approval authorization): Add a dedicated named `MJ: Authorizations` check for `CodeApprovalStatus = 'Approved'` transitions (beyond distinct-user self-approval refusal) in the next governance slice.
  - `#17` (Memory Manager cache ownership): Confirm on-demand `Revoked`/`Archived` note read path and `AIEngine.Config(true)` refresh ownership in the Wave 2 memory slice.

---

### Slice 0.5: Gold-Set Extraction Baselines (`ScorerVersion = 1.2.0`)

#### 1. Wave 0 Real-Pipeline Baseline (`Canon-Wave0-RealDocs-10`, Corpus `1.1.0`)

Executed end-to-end through the **real 3-stage ContentPipeline** (`SegmentStage` `Structural` → `TagStage` `DeterministicMarkdownKeyword` → `GraphStage` `Deterministic`) over **10 real MJ repository guides** under `guides/*.md` across 5 domains (2 documents per domain). Gold `Describes`/`Measures`/`Implements` edges follow MJ's `Artifact -> Concept` direction, literal section headings/doc titles are stripped from gold `Synonyms`, and `GoldSetScorer` v1.2.0 uses one-to-one matching (reporting collisions without zeroing entire documents).

- **Provenance**: `DraftedByModel: "claude-opus-4-6 (distinct from Wave 0 deterministic Segment/Tag/Graph extractor)"`, `SponsorSpotCheckStatus: "Pending"`, `CorpusKind: "real-pipeline-corpus"`
- **Machine-Readable Snapshot**: [`packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-real-pipeline-baseline.json`](../packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-real-pipeline-baseline.json) (includes full `PredictedConcepts`, `PredictedEdges`, `CollisionCount`, and `EquivalenceCollisions` per document)

| Dimension | Averaging | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|---|
| **Concepts** | Micro | 3 | 58 | 30 | 33 | 61 | **0.0492** | **0.0909** | **0.0638** |
| **Concepts** | Macro | — | — | — | — | — | **0.1167** | **0.0917** | **0.1019** |
| **Edges** | Micro | 1 | 39 | 22 | 23 | 40 | **0.0250** | **0.0435** | **0.0317** |
| **Edges** | Macro | — | — | — | — | — | **0.0333** | **0.0500** | **0.0400** |

**Diagnostic Takeaways (Honest Wave 0 Floor Before Wave 1+ LLM Extraction)**:
1. **Heading over-fragmentation**: On real multi-section Markdown guides, `DeterministicConceptSynthesizer` mints 61 heading-derived concepts vs. 33 gold domain concepts.
2. **One-to-one collision diagnostics**: 1 candidate equivalence collision (`real-doc-08-content-pipeline`) is recorded in `EquivalenceCollisions` without blanking the document's unrelated matches.
3. **Minimal semantic edge grounding on raw prose**: 1 true-positive edge (`real-doc-05`: `MJ: AI Agents --Describes--> Three-Table Configuration Cascade`) out of 23 gold edges (`Micro Edge F1 = 0.0317`), while `Governs` edges remain honest misses until Wave 1+ LLM synthesis.

#### 2. Rule-Based Synthesizer on Synthetic Fixtures (`Canon-Wave0-GoldSet-15`, Unit Test Only)

> **Scope Notice**: Measures **the rule-based synthesizer on synthetic fixtures** (`CorpusKind: "synthetic-fixture-unit-test"`, `DraftedByModel: "claude-opus-4-6 (synthetic fixture authoring)"`, `SponsorSpotCheckStatus: "Pending"`, pre-chunked inputs bypassing `Segment` and `Tag`). Retained as a deterministic unit-test suite for `ClusterContentIntoConceptSeeds`, `DeterministicConceptSynthesizer`, and `GoldSetScorer`; **not** an end-to-end extraction baseline.

- **Machine-Readable Snapshot**: [`packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-baseline.json`](../packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-baseline.json)

| Dimension (Synthetic Fixtures) | Averaging | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|---|
| **Concepts** | Micro | 31 | 13 | 29 | 60 | 44 | **0.7045** | **0.5167** | **0.5962** |
| **Concepts** | Macro | — | — | — | — | — | **0.7111** | **0.5167** | **0.5968** |
| **Edges** | Micro | 46 | 18 | 22 | 68 | 64 | **0.7188** | **0.6765** | **0.6970** |
| **Edges** | Macro | — | — | — | — | — | **0.7233** | **0.6789** | **0.6940** |

---

### Slice 0.6: Per-Graph Live-Model Answer Evaluation Baseline (`IT197`, D34/D35)

- **Suite & Runner**: `IT197 - Canon Live-Model Per-Graph Answer Evaluation` (`canon-answer-eval-live.CAEL1`, `Integration Tests — Live Model`, `RequiresLiveModel: true`), using the **real `Get Graph Context` action** (`ActionEngineServer.Instance.RunAction`) + real live answering LLM + strictly distinct non-answering judge LLM shown both answers in **both presentation orders** (`D34-cross-model-both-orders/v1`).
- **Models**: Answering = **`Gemini 2.5 Flash`** (`Google`, `gemini-2.5-flash`) | Judge = **`GPT-4o-mini`** (`OpenAI`, `gpt-4o-mini`).
- **Machine-Readable Snapshot**: [`plans/canon-wave0-answer-eval-baseline.json`](canon-wave0-answer-eval-baseline.json) (`Canon-Wave0-SeededGraphs-LiveEval` v1.0.0, captured `2026-11-29T11:56:42Z`).

| Graph | Questions | Context Matched | Wins / Losses / Ties | Order Consistent (Pos. Bias) | Canon-ON Acc / Comp | Canon-OFF Acc / Comp | Acc Lift / Comp Lift |
|---|---:|---:|---|---:|---|---|---|
| **`MJ Canon`** | 6 | 6 / 6 | **6W / 0L / 0T** | 6 / 6 (0) | **0.8964 / 0.8667** | 0.0000 / 0.0000 | **+0.8964 / +0.8667** |
| **`Library Knowledge`** | 4 | 0 / 4 | **0W / 0L / 4T** | 4 / 4 (0) | **0.5000 / 0.4375** | 0.5000 / 0.4375 | **+0.0000 / +0.0000** |
| **Overall** | 10 | 6 / 10 | **6W / 0L / 4T** | **10 / 10 (0)** | **0.7379 / 0.6950** | 0.2000 / 0.1750 | **+0.5379 / +0.5200** |

**Diagnostic Notes**:
- On **`MJ Canon`**, real `Get Graph Context` grounded every schema/FK question (`883`–`9,089` chars of live graph context), turning `0.0000` ungrounded baselines into `0.8964` accuracy / `0.8667` completeness (`6/6` wins across both judge orders). Real partial misses remain visible (e.g., `mj-canon-q-003` accuracy `0.50`, `mj-canon-q-001` completeness `0.50`).
- On **`Library Knowledge`**, the graph starts unpopulated in Wave 0 (`0/4` context matches, `4/4` ties, `+0.0000` lift), establishing an honest pre-ingestion floor for Wave 1+ MJ Docs indexing lift.
- Deterministic unit-test fixtures for rubric/ambiguity/lift math live in `packages/ContentPipeline/engine/src/evaluation/answer-eval/` (moved out of browser-loaded `@memberjunction/core-entities`).
