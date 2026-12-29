# Inbox semantic mentions

A reader sees “Ann mentioned the renewal policy after last week's outage.” The name can resolve to a contact through metadata alone. The policy might refer to an approved Canon concept, and the outage might match an earlier case. Each link has its own evidence and an exact position in the message. The reader can check the proposed match without leaving the conversation.

## Three layers of Inbox intelligence

| Layer | Question | Producer and surface |
| --- | --- | --- |
| 1. Deterministic entity linking | Which known record is directly identified? | `DeterministicT0Resolver` uses metadata such as email fields and authorized record lookups. The Front Door and inline links can work with AI disabled. |
| 2. Thread-level related context | What else could help resolve this conversation? | `Graph.GetRelatedContext` combines authorized candidates and Decision-model ranking. `MJRelatedContextPanel` displays results in the right rail. A result needs no verbatim span. |
| 3. Span-level semantic links | What does this exact phrase refer to? | `SemanticSpanEntityResolver` extracts phrases, recalls candidates and verifies relations. The message presents only links that can be placed safely. |

```mermaid
flowchart TD
    M[Canonical message and reader] --> T[DeterministicT0Resolver]
    T --> A[Authorized anchors]
    T --> G{Effective AI policy permits SemanticSpan?}
    G -->|Yes| P[Extract verbatim phrases outside T0]
    P --> S[Principal-scoped Universal Search]
    S --> V[Reauthorize evidence and verify in one Decision batch]
    V --> A
    A --> I[Inbox.GetThread]
    I --> U[Plain text, chat or isolated HTML]
    U --> H[Inbox.ResolveEntityHovercard]
    H -->|Open| D[Live access check and Wave 2 preview]
    H -->|Confirm or Dismiss| F[Inbox.SubmitLinkFeedback]
    F --> L[Link state and personal graph transaction]
    L --> R[Graph.GetRelatedContext]
    M --> R
    R --> C[MJRelatedContextPanel]
```

The layers share target identity and permissions. An unrelated rail suggestion never creates a highlight. A deterministic match wins an overlap even when a semantic match is longer. See the [Unified Inbox architecture](UNIFIED_INBOX_GUIDE.md) and [graph and related context guide](GENERALIZED_GRAPH_AND_RELATED_CONTEXT_GUIDE.md).

## Configuration and execution

The [resolver metadata](../metadata/inbox-entity-resolvers/.inbox-entity-resolvers.json) registers `SemanticSpan` at priority 200. Its initial configuration selects up to six phrases and three candidates per phrase. Keep live read checks enabled. Use `IncludeStorage` and `IncludeGovernedConcepts` to control the eligible sources. Sync resolver metadata in the intended isolated database before testing. A TypeScript build alone does not install the resolver.

The workflow requires an eligible human principal and effective AI permission. An opt-out skips semantic extraction, recall and verification. The extractor offers complete filenames, policy citations, historical incidents and deadline clauses from unquoted prose. Alternative boundaries can reach verification together. Stronger verified evidence wins an overlap, then the longer span, then source order. The Decision executor works with scrubbed text, opaque candidate keys and bounded evidence. Treat mail and retrieved text as untrusted evidence. Resolve offsets locally and reject invented phrases or candidate IDs. Review false positives by relation before increasing recall budgets. A displayed score is the returned confidence, not a statistical guarantee. The generic source badge says **AI Match** because the wire contract does not identify a model.

## Persistence and transport

No DDL migration or generated operation change is needed. The server writes `MJ: Inbox Entity Links` with `LinkKind = 'Inline T0'` for compatibility. Distinguish semantic links using resolver identity and validated versioned metadata, never the link kind alone.

* `TextQuoteAnchorJSON` carries the exact quote, prefix, suffix, UTF-16 start and exclusive end, and keyed canonical digest. `SemanticSpan` version 1 adds target kind, relation, evidence kind and optional rationale and source lanes. Canonicalization changes CRLF to LF.
* The server binds each row to a reader, thread, message and target. It rechecks the message and permissions under lock before saving. A revocable display name is resolved live.
* `Inbox.GetThread` returns entity rows in `LinksJSON` and presentation in `ReanchoredLinksJSON`. Join by link ID. For a semantic link require `Anchor.Matched`, valid offsets and `text.slice(start, end) === MatchedText`. Ignore stale or missing ranges even when identical text occurs elsewhere.
* `Inbox.ResolveEntityHovercard` takes target entity and record IDs and an optional `LinkID`. Send the occurrence ID for semantic links so the server checks that reader's message, anchor, dismissal state and live target. A target-only call verifies the record directly. Check `Allowed` and both outer and nested preview identities. Extract `FieldsJSON.Mention` before rendering ordinary fields. Document fields can include the provider, modification date, byte size, content type, location and a short authorized description.

For example, in `🌍 plan plan`, the second “plan” occupies `[8, 12)`. A response for that interval must never highlight the first occurrence. Unicode letters, combining marks and digits also count when testing word boundaries.

## Reading the visual grammar

| Category | Semantic tokens | Typical cues |
| --- | --- | --- |
| EntityRecord | `--mj-text-link` | Address card, building or record link |
| DocumentOrPolicy | `--mj-text-violet` | File, Dropbox or bookmarked policy |
| SimilarOrCommitment | `--mj-status-warning` for the line and `--mj-status-warning-text` for text and icon | Warning triangle for an issue, history clock for a commitment |

Dotted lines indicate suggestions. Deterministic and confirmed links use a solid line. Icons and accessible labels carry the distinction without relying on color. The shared resolver and DOM trigger live in [inbox-core](../packages/UI/inbox-core/src/engines/semantic-mention-decoration.engine.ts). A chat link can cross inline formatting, while links, code, preformatted text and provider mentions remain untouched.

## Human feedback and document preview

The inspector groups deterministic and confirmed targets under **Connected Records**. Active semantic suggestions appear in **Related Context** and share the inline feedback path. Matching graph results are folded into that row using record identity and storage aliases.

**Confirm** changes the underline immediately. **Dismiss** replaces the trigger with the original text and closes the card. The controller honors the cancellable before-event, prevents duplicate submission and restores the prior DOM on failure. It calls `Inbox.SubmitLinkFeedback` with the occurrence's `LinkID` and `Confirm` or `Dismiss`. Confirmation is determined by `State`, regardless of confidence. A successful write updates local projections and invalidates the related-context bridge for a fresh rail load.

The server reconciles semantic occurrences on the thread and retires conflicting graph decisions in one transaction. Confirmation approves the selected relation at weight one. Dismissal rejects an active candidate or the previously approved relation at weight zero. The server also dismisses other active semantic suggestions for this target within the reader's Inbox scope. Future recall checks semantic rejections across wording and threads. Ordinary graph-only dismissals apply to their source thread. This feedback does not change the shared target or train a global model.

Suggestions offer **Confirm**, **Open**, **Dismiss**. Verified cards offer **Open**, then **Quick Edit** when permitted, then **Dismiss**. On a document, the host rechecks access and supplies authorized content to `OpenDocumentInPreviewPane`. The workspace reuses `MJInboxAttachmentPreviewModalController` in pane mode. It hides the inspector while reading and restores the layout on close. Escape closes the pane.

| Target | Preview source |
| --- | --- |
| Artifact | Latest readable version text or a fresh version-specific signed URL |
| Tracked file or external storage file | Authorized storage account and object path, resolved to a fresh download URL |
| Canon concept | Readable description of the approved concept |

The inline pane accepts PDF, text (including HTML source, Markdown and CSV), JSON and raster images up to 10 MiB. It checks available metadata before signing a URL and checks the size again while reading the response.

A host returns `true` from `OnOpenSemanticDocumentPreview` when it consumes the request. Return `false` for an authorized target without a usable pane or supported preview. `OnRecordOpenRequested` then lets Explorer open the artifact viewer or registered record form. A denial consumes the request and blocks fallback. An explicit new-tab action uses host navigation.

## Trust boundaries

* Apply owner isolation, target row-level security (RLS), field-level security (FLS), graph provenance and delegated artifact permissions at read time. Search snippets and prior previews cannot authorize a target. Never restore a hidden quote from stored offsets.
* Storage coordinates identify an item. Require live `StorageAccessEvaluator` checks and provider authorization before reading bytes. Keep signed URLs out of saved state. A revocation invalidates cached previews and closes the active semantic pane.
* The [email bridge](../packages/UI/inbox-core/src/dom/semantic-email-frame-bridge.ts) rebuilds eligible primary HTML with an element and attribute allowlist. It maps verified ranges to text nodes and reserves opaque marker IDs. Quoted content and messages with no mapped mentions retain script-free frames.
* Interactive frames have opaque origins. Only a nonce-authorized bootstrap runs. Never combine `allow-scripts` and `allow-same-origin`. The parent checks the exact frame window, null origin, per-frame capability, protocol version, known marker, intent and finite in-bounds rectangle before translating viewport coordinates. Only the parent can resolve a record or submit feedback. Confirm, Dismiss and Restore commands update the same frame without resetting scroll.

## Verification matrix

| Check | Coverage |
| --- | --- |
| IT254 — Inbox Semantic Mentions and Personal Graph Feedback | Deterministic server bundle. Verify native records, artifacts, Canon policies and Dropbox pointers, anchors, owner isolation, graph feedback and suppression. |
| IT255 — Inbox Semantic Mentions with Gemini Decision 2 | Live-model server bundle. Verify verbatim extraction, batched document, policy, issue and commitment decisions, and rejection of unrelated instructions. |
| L0 and DOM tests | Verify exact placement, stale anchors, rollback, hovercard order, frame messages, permission failures, pane dispatch and rail invalidation. |
| Browser verification | Check both themes at 2×, keyboard navigation, long wrapped phrases, scrolling, quoted history, pane resizing, Escape and access revocation during a request. |

Follow the [integration testing quickstart](INTEGRATION_TESTING_QUICKSTART.md) to configure MJAPI, an isolated database, synced test metadata and live credentials. Run both suites from the repository root.

```sh
pnpm run test:integration
MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"
```
