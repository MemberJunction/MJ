# @memberjunction/content-pipeline-base

## 6.3.0-edge.9

### Patch Changes

- ef89166: Add RFC 9309 `RobotsTxtPolicy` enforcement (`Allow`/`Disallow` longest-match with UTF-8 octet normalization, ReDoS-safe wildcard `*`/`$` matching, `User-Agent` specificity, per-attempt capped `Crawl-delay`, fail-open 404 / RFC 9309 §2.3.1.4 fail-closed 5xx defaults with configurable overrides), bounded single-hop SSRF-hardened `ExternalDestinationPolicy` (private-IP/scheme/redirect-chain blocking, host allowlists, tenant path-prefix scoping, optional `<iframe>` discovery), and a resumable two-stage shallow-crawl + decision-guided `IPageSelectionStrategy` / `DecisionGuidedPageSelector` (`AIDecisionRunner`-ready with non-fatal optional Playwright screenshot capture) to `WebsiteCrawl` and `HeadlessPageRenderer`.
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [45830d2]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [49c0e2c]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [8cb6ecf]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/network-utils@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [077e75d]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [a62e908]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [27113b0]
- Updated dependencies [8d4c404]
- Updated dependencies [cd5a96a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/network-utils@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/network-utils@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- b93aba7: Canon extraction now grounds every concept and edge in a verbatim quote from the section it came from. The `Graph Concept Extraction` prompt asks for an `evidenceQuote`, and the validator locates it in the section text without an LLM (exact, normalized, then an in-order fuzzy word match, after Google LangExtract's resolver). The result is stored as `{ "Evidence": { Status, Quote, SourceText, StartOffset, EndOffset, Coverage } }` on the `SourcedFrom` edge's `Attributes`, and the citation excerpt is now the matching source passage instead of the start of the model's own description. A quote that cannot be found caps the item's confidence at 0.5; set `GraphRejectUngroundedEvidence: true` on the content source to reject such items instead.
- e028032: Canon extraction can now read each text section more than once to raise recall. Set `GraphExtractionPasses` (1–3, default 1) on a content source: later passes are shown what earlier passes found and asked only for what they missed, and the passes are merged with earlier items winning. Passes stop as soon as one adds nothing, a failed later pass keeps what earlier passes found, and media sections are extracted once. Each pass is a full model call, so spend grows with the pass count; changing the count re-extracts affected sections.
- 1f4ce82: Documents keep their structure through the content pipeline, and agents can navigate it.
  - **Pages and headings survive extraction.** PDF text keeps its pages (joined by a form feed) and a trustworthy bookmark outline becomes Markdown headings (`ParsePdfPages`, `BuildStructuredPdfText`, `AssessPdfOutline`); Word keeps headings, lists and tables (`ParseWordToStructuredText`). Set `PreserveStructure: false` in the extractor options for the old flat text.
  - **Page-aware chunks.** Segments are split at page breaks, so no chunk crosses a page and each chunk records its `PageNumber`. With no segmenter configured, Segment splits headed text by structure and paged text by page; HTML is split by its headings.
  - **Outlines, section reading, and automatic search hints.** `BuildDocumentOutline`, `LoadDocumentOutline` and `ReadDocumentSection` in `@memberjunction/content-pipeline-base` turn an item's chunks into a numbered section tree with heading paths and page ranges and read it as the calling user. New actions `Get Document Outline` and `Read Document Section` expose them to agents and are granted to the Research, Database Research and File Research agents. `Search` and `Scoped Search` automatically attach optional advisory `DocumentOutline` hints on hits from long/multi-section documents (handling IS-A subtypes and explicit-metadata vector hits, skipped under `Audience`, fail-soft) while leaving the call decision to the agent.
  - **Section summaries (opt-in, status-driven stage).** Added `SummaryStatus` and `LastSummarizedAt` columns (SQL Server + PostgreSQL) on `MJ: Content Item Chunks`, pluggable `BaseSectionSummarizer` contract and layered `ResolveSectionSummaryConfig` in `@memberjunction/content-pipeline-base`, and `@RegisterClass(BaseSectionSummarizer, 'ManagedPrompt')` `ManagedPromptSectionSummarizer`. `SegmentStage` leaves `SummaryStatus` `NULL` unless `SectionSummaries.Enabled` is `true`, in which case headed chunks start `'Pending'`; `SectionSummaryStage` (`StatusField = 'SummaryStatus'`) writes `Description` + `LastSummarizedAt` on each section's first chunk and settles continuation/short/empty chunks to `'Skipped'`; `Content Pipeline — Section Summary` polls `(SummaryStatus = 'Pending') AND (DeleteStatus IS NULL) AND (RetryAfter IS NULL OR RetryAfter <= GETUTCDATE())`.
  - **Per-content-source Document Structure graphs.** A new derived `Contains` edge type and `EnsureContentSourceDocumentStructureGraph` (`@memberjunction/content-pipeline`) provision per-content-source (or multi-source) `Knowledge` graphs walking item → sections → subsections from `ContentItemID` and `ParentChunkID` so graph permissions follow source ownership. `ForeignKeyEdgeProvider` gains `ExtraFilter` and cross-dialect parent-entity `ScopeFilter` (`ForeignKeyScopeFilter`).
  - Graph extraction now gets each chunk's full heading path ("Policies > Retention") instead of only its nearest heading.

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/network-utils@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/network-utils@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 1b0908b: Canon Wave 5 (Promotion & Evidence — Slices 5.1–5.6, Frozen Tests #9–#12) and Wave 4 carry-over closures:
  - **Promotion & Evidence (Slices 5.1–5.6, Frozen Tests #9–#12):** deterministic Impact & Confidence scoring (D29); independent AI Reviewer with strict model separation, structured Review Briefs with D41 blind-recommendation sampling & overrule calibration (D33/D41); promotion routing with `Provisional` status, D32 hard auto-approval floor, D30/D41 human-only `MJ: Graph Decision Classes` governance (`MJGraphDecisionClassEntityServer`), D31/D42 approval stamps, D54 canonical note promotion, D61 source-kind defaults; Stewards' Review Queue with D67 `ClusteringEngine` grouping, D41 counts-only Fleet View & D43 sole-source pre-delete warning in Graph Explorer; D34 counterfactual AB/BA replay verification & random holdout; and D37/D63 vector-neighbour contradiction sweep.
  - **Wave 4 carry-over closures & compatibility notes:**
    - `CanonicalizeUndirectedEdgeEndpoints` and `CanonicalGraphEdgeEndpoints` moved from `@memberjunction/core-entities-server` to `@memberjunction/core-entities` (shared by `MJGraphEdgeEntityServer` and `EntityGraphOverlayStore` with no re-exports); hosts importing those symbols from `@memberjunction/core-entities-server` should import them directly from `@memberjunction/core-entities`.
    - Brand-new graph proposals now derive their target graph strictly from the relational `PrimaryScopeEntityID = MJ: Graphs` + `PrimaryScopeRecordID` columns (the `ProposedPayload.graphId` fallback is removed). Legacy proposals recorded before this change with only `ProposedPayload.graphId` and no `MJ: Graphs` scope can no longer be settled or withdrawn by a graph `Approve` holder (no shipped metadata or migration seeds any `AIAgentLearningCycleProposal` rows).
    - `CanonContextResolver.Resolve` now resolves its default provider via `params.Provider ?? GraphEngine.Instance.ProviderToUse`, logs once and fails closed when absent, and records `'entity_match_question_truncated'` in `BudgetStats.CapsHit` when the host-configured `canon.contextResolver.maxEntityMatchQuestionLength` cap (default `2000`) is hit.
    - `SettleProposalFromAgentRequest` now verifies the narrow `GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION` scope and computes the settlement decision strictly from the row-locked stored `MJ: AI Agent Requests` row in the active transaction.
    - Pre-A42 `Canon Judged Precision Audit` requests lacking `serverCreated: true` resolve their creator from `MJ: Record Changes` (`Type = 'Create'`) so original raisers can withdraw them.
    - Documented Owner-only access under A39 in descriptions of `Predictive Studio Schema Fingerprint` and `Server Installed Version History`.

### Patch Changes

- f1087c9: Add multimodal decision-model classification (`DecisionTaxonomyClassifier`, `ClassifierKey: 'DecisionTaxonomy'`) to the Content Pipeline `TagStage`, enabling single-pass classification of raw video, audio, images, PDFs, and text into governed `MJ: Tags`, closed-set `MJ: Content Item Attributes`, and ingestion triage flags via `AIDecisionRunner` / `GeminiDecision` (`gemini-decision-1`), plus optional `ShadowDecisionClassifier` evaluation via `StartShadowDecision`.
- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [5a7e203]
- Updated dependencies [2206a9d]
- Updated dependencies [e0a9b18]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [24fdcd5]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [9ccfb50]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [d764d60]
- Updated dependencies [87241a9]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [01848f5]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4
  - @memberjunction/network-utils@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- e7a45da: Wave 0.1 Canon Full-Run Schema: adds `GraphPermission`, `SearchScopeGraph`, `AIAgentNoteSource`, `AIAgentLearningCycleProposal`, `AIAgentLearningCycleProposalSource`, `AIAgentContextItem`, additive Canon/learning/graph columns (`Provisional` status, concept effective dates, edge authority tier override, graph stale/non-human publish policies, `AIAgent.AllowInFlightMemorySearch`), SQL Server and PostgreSQL migrations, `spDeleteEntityWithCoreDependencies` updates, CodeGen entity/GraphQL/Angular artifacts, `IAgentContextItemDetails` JSONType, and polymorphic FK metadata bindings.
- 082de8a: Replace rule-based concept synthesis in ContentPipeline `GraphStage` with model extraction via the `Graph Concept Extraction` managed prompt (D56): opaque section/item provenance aliases, every extracted concept and edge written `Proposed`, strict output validation that rejects over-length or malformed entries instead of truncating them, and a prompt whose untrusted data (section text, title, heading path, tags, URL, file type, existing concepts) sits in data blocks it cannot close. No model configured means `Outcome.Skipped` with no writes (D58); a provider failure is a failure that carries its spend (`GraphModelExtractionError`); an unparseable or fully rejected response is flagged `ExtractionFailed`; an unknown call cost is reported as `null`, never 0. The AI configuration decides sampling parameters. Removes the unused rule-based clustering (`ConceptSeedClustering`, `SynthesizeCluster`), updates the `IContentSourceGraphOverlayConfig` JSON type (`MaxCostPerRunUSD`, `AIConfigurationID`, `ExtractionPromptName`), adds per-section content-hash caching and per-source cost caps, dual-DBMS deterministic (`IT201`) and live-model (`IT202`) wave 1b checks, and an SG5 replay recorded through the product extractor with its recorder committed.
- c0a0ef2: Canon Wave 1b (Findings 116–183, Slice 6.1, Slice 1b.2, Slice 1b.3, Slice 1b.4, D68, D69):
  - Isolated `GraphStage` done/retry/fatal/skipped state (`GraphOverlay:State`, `GraphOverlay:RetryCount`, `GraphOverlay:RetryNotBefore`, `GraphOverlay:RetryDelaySeconds`, `GraphOverlay:FatalReason`, `GraphOverlay:SkipReason`, `GraphFatal:<section>`, `GraphSkipped:<section>` keyed on content hash + full prompt/model/driver-capability fingerprint) with failure-only bounded retries (`canon.graph.maxRetries`, never charging retries on cancellation before section 1 or external batch cap stops while still bounding item-own unknown embedding cost), unified `IsGraphBuildingEnabled` + dirty-only server-side `MJContentSourceEntityServer`/`MJContentSourceTypeEntityServer` validation, non-persisted run-level overrides, PostgreSQL < 16 clear refusal in `GraphStage`, and `ISJSON`-guarded `Content Pipeline — Graph` `ScopeFilter` without touching `ContentItem.RetryAfter`/`RetryCount`.
  - `@memberjunction/postgresql-dataprovider`: **behavior change for all callers** — `TransformExternalSQLClause` now translates `ISJSON(...)` (using PostgreSQL 16+ `pg_input_is_valid(..., 'jsonb')` with object/array guard, matching SQL Server `ISJSON`), `JSON_VALUE(...)` (using `jsonb_typeof(... #> ARRAY[...])` + `#>> ARRAY[...]` so JSON scalars return text, JSON objects, arrays, and `null` return SQL `NULL`, and malformed text returns `NULL` on PostgreSQL for all callers whereas SQL Server raises without an `ISJSON` guard; note that on SQL Server the `CASE WHEN ISJSON(...) = 1 THEN JSON_VALUE(...)` guarded form requires a column operand and still raises at compile time on a malformed string literal), and ISO-8601 `CONVERT(..., 126|127)` in every `ExtraFilter` and `OrderBy` clause on PostgreSQL (linear-time single-pass quote scanning, zero `TRY_CAST`, zero regex JSON parsing, no version branch in SQL translation); also adds pool- and connection-target-memoized `SHOW server_version_num` detection (`ServerMajorVersion: number | null`, logging at most once per pool/connection target on failure without defaulting unknown to 14). Note also that rejected-concept name trimming in `CanonEmbeddingConfig.LookupRejectedConceptsByNameOrSynonym` uses SQL Server `TRIM(chars FROM [Name])`, which requires SQL Server compatibility level 140+ (SQL Server 2017+).
  - `@memberjunction/ai-gemini`: expanded `GeminiLLM.GetFileCapabilities()` to declare support for `audio/mpeg`, `audio/flac`, `video/mpeg`, and `video/quicktime` for all callers.
  - `@memberjunction/ai-core-plus` & `@memberjunction/ai-prompts`: report `StrippedMediaAttachments` on `AIPromptRunResult` when `AIPromptRunner` strips unsupported media blocks, and add opt-in media payload omission in persisted `AIPromptRun.Messages` via `AIPromptParams.OmitMediaPayloadsInRunLog` (opt-in and enabled by Canon only; default `AIPromptRunner` behavior unchanged).
  - Slice 6.1 (D14, D15, D37, D44, D63–D65): mandatory Canon embedding configuration (`Canon Embedding` prompt + Knowledge Hub settings + fail-closed admin notification via `NotificationEngine`), shared chunk+concept vector space with stored chunk vector reuse, in-run concept vector visibility, single-embed concept sync with full embedding spend tracking, post-extraction `Graph Concept Resolution` model verdicts (`same`/`broader`/`narrower`/`distinct`/`conflicts`, rejected suppression, `proposedSynonym` edge attribute), delete vector cleanup, zero whole-graph loads, and D44 `CoverageScore`.
  - Slice 1b.2 (D49, D57, D59): configuration-driven `Canon Extraction Strong`, `Canon Extraction Draft`, and cross-vendor `Canon Extraction Judge` tiers, corrected `REAL_DOCS_GOLD_CORPUS` v1.2.0 (29 edits + 15 approved additions), committed baseline/6.1/1b.4 producer rigs, live STRONG/DRAFT baselines, 5-run DRAFT variance, D49 judged precision, and deterministic Finding 20 exact replay verification (`IT202`/`IT203`).
  - Slice 1b.3 (D60): multi-graph per-source routing with single-extraction fan-out, strict cross-graph reader isolation, Explorer `GraphOverlayConfigurationPanel` admin UI, and dual-DBMS `IT204`.
  - Slice 1b.4 (D66): multimodal non-text extraction (images, PDFs, audio, video) with metadata-first size gating, single-call-per-media-file grouping, driver capability enforcement, untrusted media boundaries, and dual-DBMS `IT205`.
  - D68: added `'Rejected'` lifecycle status to `MJ: Graph Concepts` (`GraphConcept.Status`) with end-to-end enforcement across candidate selection, concept matching, vector sync, and reader queries so rejected concepts are never offered for reuse or surfaced as active canon.
  - D69: added the `Canon Reviewer` agent and blind human spot-audit workflow via `MJ: AI Agent Requests`, wired through `@memberjunction/server`, `@memberjunction/server-bootstrap`, and `@memberjunction/server-bootstrap-lite`.
- 09041a8: Two login Access drivers open a cookie session for a members-only site, with the user name and password from MJ: Credentials (mapped by `Configuration.AccessCredentials`, as for `Credential`) and the rest from the source's settings.

  `FormLogin` posts the login form through `network-utils`' `HttpRequest` with the SSRF guard on every hop (`HttpResponse.SetCookies` keeps each `Set-Cookie` header on its own; `SafeFetch` / `HttpRequest` gain an `OnRedirect` hook that sees each redirect and may change the next request), keeping cookies in a `tough-cookie` jar (RFC 6265 matching, public suffixes refused) (optionally after a GET of the login page for its cookies and hidden fields, as a form or JSON, with `LoginUsernameField` / `LoginPasswordField` / `LoginExtraFields`, and `LoginSuccessMarker` / `LoginFailureMarker`), following redirects through the SSRF guard and keeping their cookies. `BrowserLogin` drives the login page in the Headless renderer's browser (pre-click, user name, continue, password, submit, confirm, success selector, cookie marker). Both return the session for `SessionOrigins` (default the source's origin) as one `Cookie` header per origin in the new `AccessArtifact.OriginHeaders` (read with `AccessHeadersFor` in content-pipeline-base; every consumer of a session uses it), so a host-only or `Secure` cookie never reaches another origin and same-named cookies of different origins both survive; it expires with the first cookie or `SessionTtlMinutes`. A FormLogin seed GET that answers an error fails the login before anything is posted; a relative `LoginActionURL` resolves against the seed's final URL; a login that runs out of time reports a timeout. `BrowserLogin` checks every redirect hop against the SSRF guard (a redirected navigation becomes a checked navigation; no request that still carries its body, navigation or script fetch, is followed by a 307/308 to another origin, so credentials are never re-posted to another site; a hop to another origin drops the browser's cookie and authorization headers; other requests' redirects are followed hop by hop) and refuses WebSockets, which request routing does not see. `LoginCookieMarker` is checked against the cookies that go to the session's origins; a login whose session lives only in `localStorage` is accepted; an already-cancelled request starts no browser. It also puts the browser's storage state, cut to the session's origins (their cookies and `localStorage`; an identity provider's own cookies stay behind), in `AccessArtifact.Extensions.StorageState` (`SessionStorageState` in content-pipeline-base), and the `Headless` renderer restores it, cookies and localStorage, into each page on the session's origins: the cookies host-only, for the access hosts only. The renderer also forwards no cookie or authorization header on a subresource redirect to another origin, keeps settling (`WaitSelector`, `ScrollToBottom`) within `TimeoutMs` and the cancel signal (a `WaitSelectorTimeoutMs` of 0 or less means the default), and reads a page with no `<body>`. `SafeFetch` releases a redirect's body before calling `OnRedirect` (no socket is held when the hook refuses), and headers `OnRedirect` returns are kept under `StripHeadersOnCrossOriginRedirect`. The server-bootstrap class manifest registers both drivers.

  The `Headless` renderer loads a frame whose navigation redirects to another origin in that origin (the frame is sent on, never served the other origin's page under its own address). Restored session cookies are matched to hosts without regard to case and kept to the schemes the access origins allow (a host reached only over https gets them `Secure`; a `Secure` cookie is not restored for an http-only host), and the session's `Cookie` header is left to the browser only for the origins (scheme and host) those cookies go to. `SafeFetch` strips headers on a hop away from the origin they were chosen for, so an `OnRedirect` hook's headers for B never return to A on A → B → A.

- 09041a8: A source with a page renderer renders only what is HTML, optionally only when a plain fetch finds the page empty, and can tune how the renderer loads a page.

  When a page is rendered is a `BasePageRenderPolicy`, selected by `PageRenderMode` (`Always` or `WhenEmpty`; anything else is `Always`). Extract and the website crawl ask the same policy, and read every setting from a source's layers in one order (a blank string counts as unset, so a lower layer still decides), implemented once in `ConfigurationLayers.ts` (`ConfiguredValue`, `ConfiguredPath`, `MergedWebsiteConfiguration`, `TuningFor`): run, then source, then its `SourceSpecificConfiguration`, then the source type. Extract's own settings, `AccessResolver`'s driver key and credential mapping, and `Tuning` now use it; **`Tuning` changes order**: a source's own `Configuration.Tuning` now outranks its `SourceSpecificConfiguration.Tuning` (before, the reverse), as every other setting does. Every registered class in content-pipeline-base resolves through one `ResolveRegistered` helper. `DiscoverRequest` gains `RunConfiguration` and `TypeConfiguration` for it. The empty-page threshold is `Tuning.EmptyPageTextChars` (default 200).

  Extract and the website crawl no longer hand every http(s) address to `PageRenderer`: a HEAD (or the plain response) says what the address is, and a document file (`IsDocumentContentType`, in network-utils: PDF, Word, Excel, PowerPoint, OpenDocument, an image...) is fetched plainly; any other answer, `application/octet-stream` included, is rendered as before. `Configuration.PageRenderMode: 'WhenEmpty'` fetches each page plainly first and renders only an empty, script-only page (`LooksLikeEmptyPage`, a scan linear in the page's length; only `<svg/>` is taken as self-closing, so a `<script/>`'s or `<style/>`'s text is never counted) or one the site refused to the plain fetch (`RendersAfterRefusal`: a 401, 403 or 5xx, not a 404, 410 or 429); the default `Always` keeps today's behaviour for HTML. A rendered page reaches the Html extractor labelled UTF-8, so the site's own `<meta charset>` does not mis-decode it. `Configuration.PageRendererOptions` (`WaitUntil`, `WaitSelector`, `WaitSelectorTimeoutMs`, `ScrollToBottom`, `UserAgent`) reaches the renderer as `PageRenderRequest.Options`; the `Headless` renderer honours them, and takes Chromium launch arguments from `HeadlessPageRenderer.LaunchArgs` or `MJ_HEADLESS_CHROMIUM_ARGS` (e.g. `--no-sandbox` in a container). Extract's plain fetch sends `Website.UserAgent` and refuses a body past `Website.MaxResponseBytes` as a lasting error.

- 09041a8: An extractor reading a single document can now set its `Date`, `Decorator` and other well-known fields. Extract proposes a single block's `Fields` on the item itself, each at its own confidence and skipping null values, as the stage's own findings (`Extract.Block`): a re-extraction replaces them and another stage's value competes on confidence. Before, only a container's children received `Fields`, and `Date` and `Decorator` cannot travel through `Columns`. A block's `Title` works as before; a `Title` in `Fields` replaces it only when more confident.
- 09041a8: The Html extractor decodes a page by its byte-order mark, else the charset it was served with (`ExtractRequest.ContentType`, new), else its own `<meta>` declaration (a declared UTF-16 means UTF-8, per the HTML standard; a declaration in a comment or inside another attribute's text does not count), else UTF-8, so a windows-1252 page keeps its accented letters. `ExtractorOptions.Html.TitleSelector` takes the title from an element instead of `<title>` when the site's `<title>` is the same on every page; a selector that is not valid CSS is reported. `network-utils` gains `KnownCharset` and `CharsetOfContentType`, the one charset reader the HTTP client, the Html extractor and the website crawl share.

  The content-type helpers (`IsImageContentType`, `IsTextContentType`, `IsPdfContentType`, `IsSpreadsheetContentType`, `IsWordContentType`) move from `@memberjunction/document-parsing`, which never used them itself, to `@memberjunction/network-utils` (no dependencies), with a new `IsDocumentContentType` built from them. **document-parsing no longer exports them: code that imported them from `@memberjunction/document-parsing` must import them from `@memberjunction/network-utils`** (Get File Content now does).

  The `<meta>` prescan reads a tag to its first `>` outside a quoted value, drops a self-closing slash from an unquoted value (`charset=iso-8859-1/`), lets a blank `charset=""` defer to the tag's `http-equiv`, and, like `CharsetOfContentType`, takes `charset` only as a parameter of its own (not `x-charset=`).

- 09041a8: The website crawl behind `AutotagWebsite.Discover` reports only pages it has fetched and found alive, and reads sites politely.

  A link is now fetched before it is reported: a lasting client error (a 4xx other than 408, 425 and 429) is remembered as dead and never becomes an item; a Cloudflare challenge (`cf-mitigated`), a server error or no answer is tried once more at the end of the queue and then reported for Extract to decide; a file that is not HTML is reported without its links being read. The pages one level past `MaxDepth` are fetched (to know they are alive) but not read for links. `MaxPages` keeps its meaning, the most pages whose links are read: once it is reached the pages already found are still checked and reported, unread, and dead pages, files and retries do not count. A page's `Last-Modified` (read from the crawl's own fetch) now filters it against the walk's `Since`, as a sitemap `lastmod` already did; the separate HEAD request per page that did this before is gone (a rendered page keeps the `Last-Modified` of the HEAD or plain fetch before it). `Website.CheckLeafPages: false` reports the pages whose links will not be read unfetched, as before, saving the crawl one request per page at the cost of dead links becoming items. The resume token is now version 2; a version-1 token restarts the walk from the start page.

  Politeness: each host has its own rate limiter; a host that answers 429 (or 503 with Retry-After) is slowed and the fetch retried after the longer of what it asks and an exponential backoff; a page still limited goes to the back of the queue rather than losing its links (`Configuration.Website.RateLimit`: `MaxRetries` 3, `BackoffMs` 2000, `MaxBackoffMs` 60000, `RequestsPerSecond` 10, `MinRequestsPerSecond` 0.5).

  `RetryAfter` (`ParseRetryAfterValue`, `ExtractRetryAfterFromError`), `RetryRunner` (`WithRetry`, which gains a `Sleep` hook) and `RateLimiter` move from `@memberjunction/integration-engine` to `@memberjunction/network-utils`, unchanged otherwise, so the crawl shares them; integration-engine now imports them from there and **no longer exports them: code that imported them from `@memberjunction/integration-engine` must import them from `@memberjunction/network-utils`**. `Website.Concurrency` (default 1) fetches that many pages at a time.

  New, all off by default: `Website.MergeWwwAndScheme`, `StripTrackingParams` / `StripQueryParams`, `DedupCanonical`, `DedupRedirects`, `LoopLimit`, `SkipCalendarPaths`, `IncludePatterns` / `ExcludePatterns` (substrings, or `re:` regular expressions; the start page is always visited for its links), `UserAgent` (default `Mozilla/5.0 (compatible; MemberJunction/1.0)`, for the crawl's and Extract's plain requests; before, they sent the runtime's own) and `MaxResponseBytes`. A page's body that has not finished arriving 30 s after its headers, or when the walk is cancelled, is given up rather than read forever. `network-utils` gains `HttpRequestConfig.UserAgent` and `MaxResponseBytes` (refused while reading, `HttpError.IsTooLarge`; an error answer past it keeps its status, with no body). A sitemap is read up to the protocol's 50 MB rather than `MaxResponseBytes`, and a sitemap that cannot be read is logged. The options are documented on `IContentSourceConfiguration` (metadata JSONType); the generated `MJContentSourceEntity_IContentSource*` types are regenerated with them. To change the crawl, subclass: `AutotagWebsite.CreateCrawl` / `CreateCrawlFetchers`, and `WebsiteCrawl.ParsePage` / `CreateScope` / `CreateRateLimiter` are protected extension points.

  Safety and order: a URL the SSRF guard refuses is dropped (never rendered, retried or reported); a link that redirects off the site or onto an excluded page is not reported; `RootURL` is matched by origin and path segment (`/docs` does not cover `/docs-private`, and a look-alike host or another port is outside); robots.txt- and index-named sitemaps are read only on the start page's site, an HTML answer is not a sitemap, and sitemap reading resumes across parts. In `Always` mode a HEAD answering 429, 503 with Retry-After, or a challenge backs off instead of rendering; a failed render keeps the plain fetch's `retry-after` / `cf-mitigated`; a host's pause is capped at `MaxBackoffMs`, and only a real answer counts as a success for the rate limiter. The crawl's settings follow the pipeline's order: run, source `Configuration`, `SourceSpecificConfiguration` (its flat crawl keys included), source type, then the type's declared defaults. Each walk carries its own request, so overlapping walks on one driver never share a session or drop the SSRF guard. `MaxPages` of 0 or less means no limit; a duplicate page (`DedupCanonical` / `DedupRedirects`) does not count toward it. Login sessions' per-origin cookies (`AccessArtifact.OriginHeaders`) are sent by the crawl and by the RSS feed driver only to their own origin.

  The RSS feed driver sends a session only when the feed is on one of the session's origins (`AccessAppliesTo`, content-pipeline-base, which the content fetcher now shares). A page outside the results claims no dedup identity, so it cannot hide the page it redirects to or names as canonical; a start page outside the results that lands on a page inside them reports where it landed. A blank or null key in the settings' own `Website` no longer hides the same flat setting.

### Patch Changes

- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [1be3deb]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [c1bcf3e]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [09041a8]
- Updated dependencies [0c36252]
- Updated dependencies [a944b44]
- Updated dependencies [09041a8]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/network-utils@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 30460b0: Canon unification phase U0 (findings F3, F4, F11) and three integration-check repairs.
  - **Edge type registry (F3).** Seeds the edge types the derived providers emit (`Subsets`, `Is A`, `References`, `Reads`, `Composes`, `Field Of`) as provider-only rows, plus `Same As` and `Preferred Over`. Retires `NarrowerThan` as a stored type (it is BroaderThan's inverse label; `AllowStored = 0`). Seeds `MJ: Graph Edge Type Endpoints` rows for `Defines`, `Describes`, `Measures` and `Implements`. A unit test fails when a provider or the synthesizer emits an edge type name with no seeded row.
  - **One direction for the concept edges (F4).** `Defines`, `Describes`, `Measures` and `Implements` run artifact to concept. The Content Pipeline synthesizer now writes them that way, so a pipeline-trained metric concept appears in `ExplainEntity`'s `MeasuringQueries`. Two on-demand FieldRules Record Processes (dry run first) flip edges stored the old way and retype `NarrowerThan` edges.
  - **Proposers check the contract before writing.** `EntityGraphOverlayStore` refuses, logs and counts (`RejectedEdgeCount`) an edge whose type has no row or whose endpoints break the type's endpoint rows. `GraphEdgeEndpointAllows` is the shared rule.
  - **Delete stages (F11).** `GraphEvidenceRetractor` already removes the `Inferred` edges both delete stages leave behind; `DeleteStage` now also keeps a chunk as a tombstone while a `Declared` graph edge still names it, so that edge never points at nothing.
  - **Integration checks.** `fls-closeout-client` probes REST readiness on a scoped route, so CW7/CW8 no longer run before MJAPI's scope cache has the minted key's `full_access` rule (REST enforces key scopes since MJ 6817). `work-bus-core` gives the context user an active Chief of Staff policy for WBC10 (wakes need one since MJ 6825) and restores it in teardown.

- d7a630c: Semantic graph authority tiers are now fully metadata-driven, and the graph engine accepts pluggable access policies (minor: adds three `MJ: Graph Types` columns).
  - `MJ: Graph Types` gains `DefaultAuthorityTierID`, `DefaultConceptTaxonomyMode` and `DefaultGroundingMode`. The Graph stage reads the target graph's real type and fills in what a content source leaves unset from it; `IsCanon` comes from the graph type, never from a configured type name. Seeded types keep their previous behaviour, and Network graphs now default to `Constrained` as documented.
  - Authority tier precedence comes only from `MJ: Graph Authority Tiers` rows: `AuthorityTierPrecedence` is removed and `GetAuthorityTierRank` requires the tier rows. A source may name its tier by ID (`AuthorityTierID`) or name; a name that matches no active tier fails the stage. A source with no tier is unranked instead of silently `Reference`. The `IContentSourceGraphOverlayConfig` keys `Enabled`, `DefaultAuthorityTier` and `DefaultAuthorityTierID` are honoured.
  - `GraphEngine` runs `BaseGraphNodeAccessPolicy` (per entity, `Extend` or `Replace`) and `BaseGraphEdgeAccessPolicy` (per edge type) registrations. Policies only narrow, run once per entity per viewer, and fail closed when they throw or cannot be created.
  - Built-in provenance policies: a content item, its chunks and the concepts synthesized from them are visible only to someone who can read the source record. An `Approved` concept in a Canon graph stays visible to anyone who can read concepts.
  - Edge type names are compared ignoring case and whitespace when filtering edges and when finding an edge access policy, matching how the content pipeline resolves them on write, so an edge cannot skip its policy because its name is spaced differently. Providers that name no edge type fall back to `RelatedTo`, the seeded type. `IsCanonGraph` decides from the graph type's `IsCanon` flag only, no longer from a graph named "MJ Canon".
  - The seeded edge type `Broader Than` (inverse `Narrower Than`) is renamed `BroaderThan` (inverse `NarrowerThan`), so every seeded edge type name is CamelCase. The row keeps its ID, and the content pipeline now writes the CamelCase name.

### Patch Changes

- 31f66b3: Docs only: guides, READMEs and two doc comments now describe what the code does (semantic graphs and Canon, search-scope permissions, taxonomy tagging, the Classify and Tags dashboards, the hierarchy tree, AI providers, testing oracles, SQL Server binary saves, and draft workflows). No code logic changes.
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [30460b0]
- Updated dependencies [916fe91]
- Updated dependencies [d7a630c]
- Updated dependencies [dfc0449]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [9499d4b]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [942e220]
- Updated dependencies [346795c]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [193d979]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 8c2b0d0: Content pipeline: a driver can fetch a page of its own locators in one session. A driver may implement `FetchBatch({ URLs, ... })`, returning one result per locator (its bytes, or the error its fetch ended in). Stages gain an optional bulk step, `Prepare(records, context)`, that the processor runs over a page before any record runs (only for the run's first stage); Extract uses it to call `FetchBatch` once per source in the page, and each item then reads what came back for it. An item the batch did not return is fetched alone; one whose batch fetch failed fails (a permanent 4xx) or retries (anything else) alone, as a single fetch would; a `Prepare` that fails is logged and every record runs as before. The processor now pages a run whose first stage has a `Prepare` even when its last stage has no `Finalize`, finishing each record exactly as a single-record run does.
- 8c2b0d0: Content pipeline: the website crawler's Discover gains sitemap seeding, walks in parts and page rendering, and Extract can read pages through a renderer.

  `AutotagWebsite.Discover` now runs `WebsiteCrawl`: breadth-first over in-scope links (same root URL, pattern, `MaxDepth` and sibling-path rules as before), with its frontier and the URLs it has seen kept in a compact resume token, so a crawl past its deadline carries on in its next walk (each part reads at least one page, so a walk always moves on). New `Configuration.Website` settings: `UseSitemaps` (seed from the sitemaps robots.txt names, else /sitemap.xml, following sitemap indexes; a page whose `lastmod` is older than the walk's `Since` is not reported but its links are followed), `SitemapURLs`, `CrawlDelayMs` (default 1000), `MaxPages` and `RenderTimeoutMs`. The legacy `Autotag` crawl is unchanged.

  Page rendering: `BasePageRenderer` (content-pipeline-base) is a registered way of loading a page as a browser builds it, chosen per source with `Configuration.PageRenderer`. The pipeline ships `Headless` (`HeadlessPageRenderer`), which loads pages in a headless Chromium through Playwright, an optional peer dependency imported only when a page is rendered; one browser is shared and closed after a minute idle. Every request a rendered page makes is refused when it resolves to a private or reserved address (MJ's SSRF guard), checked at every redirect hop (Playwright's route sees only a redirect's first request, so the renderer fetches each request without following redirects: the page's own redirects are checked and followed one navigation at a time, and those of what it loads are followed hop by hop in the route). The page may open no WebSocket. The source's session headers go only to the session's own origins, hop by hop. The crawler reads pages through the source's renderer, and Extract fetches a web page through it when the source names one and its driver has no `Fetch` of its own; a page the renderer reports as an error status fails as an HTTP fetch would. Login works as before, through the Access layer.

- 8c2b0d0: Content pipeline: a `Manifest` extractor expands a CSV or TSV that lists documents into child items, the way an archive expands into its members. Each row becomes a Content Item with `ParentID` set to the manifest, so a Sync leaves the rows alone unless the manifest is removed and a re-extraction retires rows no longer listed. A row with text is complete as listed; a row with only a link becomes an item at that link (relative links resolve against the manifest's address), which its own Extract fetches through the source's fetch and Access path. Which columns hold the link, text, title, date, decorator and a stable row key is configuration (`ExtractorOptions.Manifest`), and further columns map to item columns through `Columns`, including an IS-A extension's fields. A CSV is never a manifest by default: the extractor runs only when the extractor order selects it, and it refuses a manifest with no link or text column, a configured column the header lacks, an unreadable date, or more rows than `MaxArchiveMembers` (and, like an archive, reading with no limit configured). Supporting changes in the extractor contract: `ExtractRequest.Options` carries an extractor's `ExtractorOptions[<key>]`, layered from the source type's Configuration, the source's settings and Configuration, and the run's Options; a `ContentBlock` can carry its own `URL` and well-known `Fields` (a field's `Date` replaces the inherited one); `ExtractResult.IsContainer` keeps a one-block result a container; and the confidence scale gains `DiscoveredDecorator`.
- 8c2b0d0: Content pipeline: a Discover walk can run in parts, and a driver can report removals.

  Walks in parts. A source too large to walk in one run had to finish in one go or start over every time. A driver's `Discover` may now end early by returning `{ ResumeToken }` (an `async *` generator's `return`), typically when the walk passes `DiscoverRequest.Deadline` (set from the new `Options.Tuning.DiscoverWalkBudgetMs`). The Discover stage keeps the token on the source in the new `ContentSource.DiscoverState` column (JSON, typed `IContentSourceDiscoverState`: `ResumeToken`, `WalkStartedAt`, `Mode`, `ItemsFound`) and hands it back as `DiscoverRequest.ResumeToken` on the next walk, which keeps the first part's `Since`. Until the walk finishes the source stays due (`ForceDiscovery` stays set, `LastDiscoveredAt` / `LastSyncedAt` do not move); the part that finishes stamps the first part's start and clears the state. The token is saved only when every item the part found commits: a part whose items could not be saved keeps the old token, so the next run walks that part again (and reports its removals again) instead of resuming past items that were never saved. A walk resumes only in the mode it started in. A Sync that runs in parts marks nothing for deletion by absence, since no single run saw the whole source.

  Removals. A driver can yield `{ URL, Removed: true }` for a locator it knows is gone; once the walk's items have committed, the source's top-level item at that URL is marked `DeleteStatus = 'Pending'` for the Delete stage, without waiting for a Sync. Child items go with their parent, as with Sync.

  Migration `V202611170732__v6.3.x__ContentPipeline_Discover_State` adds the column with its regenerated view, procedures, GraphQL type and form field.

- c5a5197: Content pipeline: a Retry outcome now waits and tries again instead of failing. Until now every outcome but Complete and Skipped was committed as the stage's `Failed` status, which no stage selects again, so a record a stage asked to retry (a rate limit, a timeout, a stage out of its time budget) stayed failed for good. A Retry now leaves the status ready and sets a wait on the record: Content Items and Content Item Chunks gain `RetryCount` and `RetryAfter`, the wait doubles with each Retry in a row (`Options.Tuning.RetryBackoffBaseMs`, default one minute; `RetryBackoffMaxMs`, default one hour), and every pipeline Record Process's `ScopeFilter` skips the record until `RetryAfter` has passed. A Delete that cannot finish, which already stayed `Pending`, now waits the same way instead of being selected by every run.

  Record Set Processing: a run can be stopped from the calling code. `RecordProcessExecutor.Run`/`RunByID` and `RecordSetProcessor.Process` take an optional `Signal` (an `AbortSignal`): the run starts no record after it fires and ends `Paused` without moving its resume cursor past the page it was on. Processors receive it as `RecordProcessorContext.Signal`, and the content pipeline hands it to each stage's `context.Signal` (with the stage budget), so a stage in flight can stop too; a record the run was stopped on is not committed, and stays ready.

### Patch Changes

- Updated dependencies [d4350c0]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [2d938cf]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [c5a5197]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [d1bf1c9]
- Updated dependencies [0af123e]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [1197598]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [03bb8b6]
- Updated dependencies [0ebebfe]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [28cec7d]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

- c8c48e1: Add an `Upload` content source type for content an application pushes instead of the pipeline discovering it. `ContentUploadIngestor.Ingest` takes a stored `MJ: Files` row (plus an optional origin record, linked through `MJ: Entity Record Documents` using `CompositeKey.ToCompactURLSegment()` so search's origin check applies) and creates the Content Item with `URL = upload://<FileID>` and `CallerTitle` confidence on `Name`, then can run Extract, Segment, Tag, and Embed in order for that item; `Remove` detaches `FileID` on the root `upload://<FileID>` row and marks the item, its descendants, and their chunks for deletion. Discover and Sync skip push-only sources instead of failing, so uploaded items are never treated as orphans. Delete treats a stored file as the caller's if and only if the item's locator is `upload://<FileID>` (push-only sources get no special case and there is no "keep when unsure" path; items moved onto an Upload source must be re-ingested through `ContentUploadIngestor` so they receive the `upload://` locator, otherwise their file is treated as a pipeline copy). Embed skips a read-only vector index instead of retrying.
- 539dfe3: Add Semantic Graph substrate (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`, `MJ: Graph Edges`, and `ContentSource.GraphID`), Content Pipeline `GraphStage` with `EntityGraphOverlayStore` and `DeterministicConceptSynthesizer`, deterministic `TaskGraph` DAG similarity & workflow health telemetry in `@memberjunction/ai-core-plus`, and Semantic Graph & Canon Explorer UI in `@memberjunction/ng-graph-view` and `@memberjunction/ng-dashboards`.

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [39b35f1]
- Updated dependencies [e97d95c]
- Updated dependencies [6c36fb6]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [29b16ee]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [5e4205c]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [4248fb3]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [d86bcbc]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [2274f42]
- Updated dependencies [0fb3649]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [4c0eaec]
- Updated dependencies [f26084f]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [80905a1]
- Updated dependencies [397ae9a]
- Updated dependencies [7e72c86]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [196160a]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [8c120db]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [dc38250]
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 539dfe3: Add Semantic Graph substrate (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`, `MJ: Graph Edges`, and `ContentSource.GraphID`), Content Pipeline `GraphStage` with `EntityGraphOverlayStore` and `DeterministicConceptSynthesizer`, deterministic `TaskGraph` DAG similarity & workflow health telemetry in `@memberjunction/ai-core-plus`, and Semantic Graph & Canon Explorer UI in `@memberjunction/ng-graph-view` and `@memberjunction/ng-dashboards`.

### Patch Changes

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- c8c48e1: Add an `Upload` content source type for content an application pushes instead of the pipeline discovering it. `ContentUploadIngestor.Ingest` takes a stored `MJ: Files` row (plus an optional origin record, linked through `MJ: Entity Record Documents` using `CompositeKey.ToCompactURLSegment()` so search's origin check applies) and creates the Content Item with `URL = upload://<FileID>` and `CallerTitle` confidence on `Name`, then can run Extract, Segment, Tag, and Embed in order for that item; `Remove` detaches `FileID` on the root `upload://<FileID>` row and marks the item, its descendants, and their chunks for deletion. Discover and Sync skip push-only sources instead of failing, so uploaded items are never treated as orphans. Delete treats a stored file as the caller's if and only if the item's locator is `upload://<FileID>` (push-only sources get no special case and there is no "keep when unsure" path; items moved onto an Upload source must be re-ingested through `ContentUploadIngestor` so they receive the `upload://` locator, otherwise their file is treated as a pipeline copy). Embed skips a read-only vector index instead of retrying.

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [29b16ee]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [397ae9a]
- Updated dependencies [4ef13d6]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

### Patch Changes

- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [dae1d31]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [0a348e2]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
