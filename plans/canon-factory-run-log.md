# Canon Factory Run Log

Execution and measurement log for the Canon Software Factory run ([MJ 7002](https://github.com/MemberJunction/MJ/pull/7002), branch `claude/magical-dijkstra-ypi0xf`), governed by [`plans/canon-factory-run.md`](canon-factory-run.md).

---

## Wave 0 — Foundation & Baselines

### Execution Summary (Slices `0.1`–`0.9` + Review Remediation)

All 9 Wave 0 slices were executed via the isolated Project 2 `bizapps-software-factory` instance (`SF_PROMPT_AUTH_MODE=cli-login`, `$0.00` direct paid API spend) against dedicated databases (`MJ_SF_Canon_20261128` / `MJ_SF_Canon_Clean_20261128` on SQL Server and `mj_sf_canon_pg_verify` on PostgreSQL).

| Slice | Scope | Model Spend | Wall-Clock | Remediation Rounds & Outcome | Re-Planned? | Schema Changes |
|---|---|---:|---:|---|---|---|
| **0.1** | Full Canon Schema (`V202611281150` SQL Server + PG via `pg-migrate-v2`) | `$0.00` (`cli-login`) | ~65m (incl. PG rebake + review pass) | 2 rounds: (1) initial PG parity + CodeGen drift cleanup; (2) `AN-BC` review (`#4`, `#5`, `#6`): nullable `LearningCycleID`, 4 `ProposalType` + 5 `SamplerStrategy` values, `'Approved Canon'` trust-tier rename, `CK_AIAgentProposal_DistinctReviewerModel` (D33), `OPENJSON` guard, duplicate FK-prefix index removal, full clean-DB SQL + PG rebake (`222/222` PG apply). Passed. | No | Initial Wave 0 migration `V202611281150` (6 new tables, altered columns, PG twin) |
| **0.2** | Metadata, D30 Autonomy Settings, Graph Permissions & `GraphPermissionProvider` | `$0.00` (`cli-login`) | ~40m | 1 review round (`#3`, `#7`, `#8`, `#9`, `#10`): removed `MJ: Graphs` UI `ReadRLSFilterID` binding (ships OFF until Wave 3), set `Graph Permissions` `SupportsDeny = true` + user-direct `None` deny precedence + `WellKnownUserSource` server read, removed duplicate `canon.autonomy.classes`/`publishNonHumanApprovals`, stripped `"sync"` blocks. Passed. | No | None (metadata JSON only; **seeds permissions & enforces nothing yet — RLS activates in Wave 3**) |
| **0.3** | Concept/Edge Governance Inversion & `GraphEvidenceRetractor` | `$0.00` (`cli-login`) | ~35m | 1 review round (`#11`, `#12`): included `Provisional` in governance guards, used `CONCEPT_UNGOVERNED_EXCLUSIONS`, narrowed retractor edge filter to `SourcedFrom`/`Mentions` (`Status <> 'Proposed'`), threw on missing `Delete` permission to roll back tx, fixed PostgreSQL case-sensitive `LOWER(SourceRecordID/TargetRecordID)` in `GraphEvidenceRetractor`, expanded edgeless-Approved integration audit across all graphs. Passed. | No | None |
| **0.4** | Memory & Action Approval Hardening | `$0.00` (`cli-login`) | ~55m | 1 review round (`#13`–`#17`): server-sourced `UserID`/`CompanyID` + strict `SameNoteScope` on merge target revocation; tainted-run/global-constraint `Pending` hold + 7-day TTL + untrusted-data prompt guards; gated `RoutePendingNotes` behind `canon.memory.pendingNoteRoutingEnabled` (`false`), keyset pagination, no untrusted note body in `Request`, `noWakeOnResolution: true` honored in server + wake trigger; `MJActionEntityServer` `RuntimeActionConfiguration` approval reset + composite-`RecordID` self-approval refusal; DNS-pinned + allowlist-required + 5 MiB capped sandbox fetch. Passed. | No | None (`IRuntimeActionLimits` JSONType extended with `networkAccess`/`allowedNetworkHosts`) |
| **0.5** | Gold-Set Extraction Scorer & Wave 0 Real-Pipeline Baseline ([MJ 6997](https://github.com/MemberJunction/MJ/issues/6997)) | `$0.00` (`cli-login`) | ~45m | 1 review round (`#18`, `#19`, `#20`, `#21`): added real 3-stage `SegmentStage -> TagStage -> GraphStage` runner (`RealPipelineExtractionRunner`) + 10 real `guides/*.md` corpus (`REAL_DOCS_GOLD_CORPUS`) + `wave0-real-pipeline-baseline.json`; gold-first `EquivalenceResolver` blocking `Same As`-all 1.0 exploit; undirected `RelatedTo`/`SharesConceptWith`/`Same As`; honest provenance & labeling on synthetic fixtures. Passed. | Yes (added real 3-stage repo-doc baseline alongside synthetic synthesizer unit fixtures) | None |
| **0.6** | Per-Graph Answer Evaluation Harness (D35) | `$0.00` (`cli-login`) | ~30m | 1 review polish: added explicit `Provenance` (`DraftedByModel`, `SponsorSpotCheckStatus: 'Pending'`, `CorpusKind: 'synthetic-fixture-unit-test'`) labeling the deterministic CI tier honestly as synthetic fixtures (live-model lift runs on opt-in weekly tier). Passed. | No | None |
| **0.7** | Canon Gap Alerts (`Get Graph Context`) | `$0.00` (`cli-login`) | ~30m | 1 review round (`#22`, `#23`): redacted audit candidate details to `{ RecordID, Score }` only (zero concept names/descriptions), capped logged question to 500 chars, bounded audit wait to 2000ms, added `ACCESS_DENIED` (`Resolution: 'NoAccess'`, 0 gap alerts) for callers lacking graph visibility. Passed. | No | None |
| **0.8** | Canon & Semantic Graphs Guide + Integration Test Suite (`IT196`) | `$0.00` (`cli-login`) | ~40m | 1 review round (`#1`, `#24`): migrated all Wave 0 integration checks into CI-executed `packages/TestingFramework/integration-test-suite/src/checks/canon-wave0.checks.ts` (`IT196`, `CW1`–`CW8`, proven 8/8 on both SQL Server and PostgreSQL); removed unexecuted orphan check scripts; updated `guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md` (`"seeded, not yet read"`, Wave 3 RLS note) + added `guides/**` CI trigger. Passed. | No | None |
| **0.9** | PostgreSQL Migration Rule Update (`D25`, `D26`) | `$0.00` (`cli-login`) | ~15m | Clean first pass; updated written migration rules to reflect `pg-migrate-v2` dual-platform requirement. Passed. | No | None |

### PostgreSQL Parity Work Picked Up from `next`

- During Wave 0 CI verification, `Integration (PostgreSQL, deterministic)` surfaced pre-existing PG parity gaps and `codegen-determinism.CD6` status. We restored `"codegen-determinism.CD6"` in `.github/integration-known-failures/postgresql.json` with the exact `CD1`–`CD5` reason text, verified `prune-pg-parity-gap --mode=gate` reports **0 gaps**, and ran full clean-DB PG apply (`222/222` migrations) + native PG CodeGen rebake (`mj migrate rebake --capture-only`) + live `IT196` (`8/8` passed on PostgreSQL).
- Running `IT196` live on PostgreSQL also caught and fixed a real case-sensitivity bug in `GraphEvidenceRetractor.ts` (`LOWER([SourceRecordID])` / `LOWER([TargetRecordID])` on `VARCHAR(450)` endpoints).

### Operational Notes (What Ships Switched Off vs. Active on Default Hosts)

- **Slice `0.2` (Graph Permissions & RLS)**: Seeds `MJ: Graph Permissions` (`MJ Canon` -> `UI` role `Read`) and registers `GraphPermissionProvider` (`SupportsDeny = true`), **and enforces nothing on `MJ: Graphs` reads yet**. `MJ: Graphs` UI `ReadRLSFilterID` ships `NULL`; RLS enforcement activates in Wave 3.
- **Slice `0.4` (What Turns On for Hosts with No Setting)**:
  - **Active by default (safety hardening)**: `MJActionEntityServer` resets `CodeApprovalStatus` to `'Pending'` on any `Code`/`UserPrompt`/`Type`/`RuntimeActionConfiguration` edit and refuses self-approval by the latest `MJ: Record Changes` author; `TestRuntimeAction` forces `networkAccess = false` on ephemeral inline actions; `RuntimeActionConfiguration` requires non-empty `allowedNetworkHosts` whenever `networkAccess === true`; `networkFetch` pins DNS, enforces allowlist, and caps responses at 5 MiB; `MemoryManagerAgent` sources `UserID`/`CompanyID` strictly from server run/conversation ownership, verifies `SameNoteScope` on merge revocation, and holds global `Constraint` notes and tainted-run/conversation extractions in `Pending` (7-day TTL).
  - **Switched OFF by default**: `canon.memory.pendingNoteRoutingEnabled = "false"` (as well as all Wave 0 autonomy/sleep/resolver flags: `policyApprovalEnabled`, `aiReviewerApprovalEnabled`, `randomHoldoutEnabled`, `dreamingEnabled`, `harnessRefinerEnabled`, `contextResolverEnabled`, `retrospectiveProposalsEnabled`).

### Open Non-Blocking Follow-Ups & Sponsor-Held Items

- **Deferred non-blocking items from `AN-BC` review (`299ee6475f`)**:
  - `#17` (Action code approval authorization): Add a dedicated named `MJ: Authorizations` check for `CodeApprovalStatus = 'Approved'` transitions (beyond distinct-user self-approval refusal) in the next governance slice.
  - `#17` (Memory Manager cache ownership): Confirm on-demand `Revoked`/`Archived` note read path and `AIEngine.Config(true)` refresh ownership in the Wave 2 memory slice.
- **Held for the sponsor (explicitly untouched in Wave 0 per `AN-BC` `01:09:06Z` review)**:
  1. D30 autonomy granularity: per-graph vs. per-instance setting scope.
  2. Approver column on `GraphConcept` / `GraphEdge` (vs. `RecordChange` audit trail).
  3. Canon `Approved` concept deletion behavior on evidence retraction (`GraphEvidenceRetractor.ts:212-213`).
  4. `.github/CODEOWNERS` `@cmbrock-BC` assignment.

---

### Slice 0.5: Gold-Set Extraction Baselines (`ScorerVersion = 1.1.0`)

#### 1. Wave 0 Real-Pipeline Baseline (`Canon-Wave0-RealDocs-10`)

Executed end-to-end through the **real 3-stage ContentPipeline** (`SegmentStage` `Structural` → `TagStage` `DeterministicMarkdownKeyword` → `GraphStage` `Deterministic`) over **10 real MJ repository guides** under `guides/*.md` across 5 domains (2 documents per domain).

- **Provenance**: `DraftedByModel: "claude-opus-4-6 (distinct from Wave 0 deterministic Segment/Tag/Graph extractor)"`, `SponsorSpotCheckStatus: "Pending"`, `CorpusKind: "real-pipeline-corpus"`
- **Machine-Readable Snapshot**: [`packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-real-pipeline-baseline.json`](../packages/ContentPipeline/engine/src/evaluation/gold-set/wave0-real-pipeline-baseline.json)

| Dimension | Averaging | TP | FP | FN | Gold | Predicted | Precision | Recall | F1 |
|---|---|---|---|---|---|---|---|---|---|
| **Concepts** | Micro | 3 | 119 | 30 | 33 | 122 | **0.0246** | **0.0909** | **0.0387** |
| **Concepts** | Macro | — | — | — | — | — | **0.1000** | **0.0833** | **0.0905** |
| **Edges** | Micro | 0 | 49 | 23 | 23 | 49 | **0.0000** | **0.0000** | **0.0000** |
| **Edges** | Macro | — | — | — | — | — | **0.0000** | **0.0000** | **0.0000** |

**Diagnostic Takeaways (Honest Wave 0 Floor Before Wave 1+ LLM Extraction)**:
1. **Heading over-fragmentation**: On real multi-section Markdown guides, `DeterministicConceptSynthesizer` mints 122 heading-derived concepts vs. 33 gold domain concepts (including split inline-code fragments).
2. **Document-tag synonym over-merging**: Wave 0's rule-based synthesizer copies shared document-level `TagStage` tags into every concept's `Synonyms` array, triggering 6 candidate equivalence collisions caught by the gold-first `EquivalenceResolver` anti-collapse guard.
3. **Zero semantic edge grounding on raw prose**: Heuristic token overlap misses the hand-labeled `Governs` / `Describes` / `Measures` / `Implements` edges against real MJ entities (`Edge F1 = 0.0000`).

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

### Slice 0.6: Per-Graph Answer Evaluation Harness (Synthetic CI Fixture Tier)

- **Provenance**: `DraftedByModel: "claude-opus-4-6 (deterministic fixture responses; zero live LLM invocations)"`, `SponsorSpotCheckStatus: "Pending"`, `CorpusKind: "synthetic-fixture-unit-test"`
- **Machine-Readable Snapshot**: [`plans/canon-wave0-answer-eval-baseline.json`](canon-wave0-answer-eval-baseline.json)
- **Scope**: 24 deterministic fixture questions across 3 graphs (`Overall Canon-ON Accuracy = 0.9583` vs. `Canon-OFF = 0.0764`, `23/24` pass rate with `fin-q-006` intentionally modeling the `Proposed` withholding boundary). Verifies rubric scoring, ambiguity handling, user-correction ingestion, and lift math offline in CI; live-model lift is measured via the opt-in `LiveModelWeeklyAnswerDriver` tier.
