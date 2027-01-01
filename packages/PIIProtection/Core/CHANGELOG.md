# @memberjunction/pii-protection

## 6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- cd5a96a: Add the platform-wide `MJ: Redaction Modes` plugin architecture, `@memberjunction/pii-protection-mj` bridge package, four first-class PII Core Actions (`Detect PII`, `Redact Text`, `Rehydrate Redacted Text`, `Scrub Structured Data`) with declarative actions/skill/prompt metadata, automated Knowledge Hub Feature Pipeline PII scrubbing (spec, engine, and visual builder + config UI), `ContentPipeline` `ScrubPIIStage`, and `.mjdiag` Diagnostics Stage-2 PII scrubbing.

### Patch Changes

- eb9c69d: Fix pre-existing `next` CI unit-test flakes and hygiene gates: replace wall-clock 25ms `setTimeout` race in DesktopApp auto-updater test with deterministic `vi.waitFor`, relax brittle 250ms wall-clock linear-time ceiling in `ScrubStructuredPayload.test.ts` for loaded CI runners, update `ml-output-binding.test.ts` expected `TaskType` list to include `quantile`, preserve `@memberjunction/ai-prompts` exports (including `BasePIIEgressService`) via `importOriginal` in ContentPipeline mocks, document internal L1 consumer chain on `MJInboxAttachmentPreviewModalController`, and rename `agent-preview-popover.dom.test.ts` to `agent-preview-popover.component.dom.test.ts` so the Angular Generic DOM coverage ratchet discovers it.
- cf585f9: Add standalone, zero-dependency, browser/Node/Edge-isomorphic L0 `@memberjunction/pii-protection` package providing Stage-1 linear-time checksummed PII and credential detection, offset-preserving Unicode/CRLF normalization, pre-scan UUID/placeholder/allow-list immunity, selective Stage-2 decision model orchestration (Skyfall logprob scoring, snippet sanitization, verbatim anchoring, asymmetric no-veto floor, timeouts, circuit breaker), extensible `PIIRedactionOperatorRegistry` with 5 built-in operators (including pure-TS synchronous SHA-256), reversible coreference-preserving `PIIVault`, bounded-holdback `PIIStreamingRehydrator`, and cycle-safe batched `ScrubStructuredPayload`.
- cab949c: Protect prompt messages and agent action outputs with opt-in PII redaction, pseudonymization or blocking. Restore authorized responses and streams while keeping prompt-run logs scrubbed. Add export and post-permission MCP and A2A scrubbing, optional Presidio and local GLiNER detectors, and a DBAutoDoc advisor that reports aggregate findings and proposes field protection settings.

  Carry protection across delegated agents, summary and naming prompts, nested templates, and inherited configurations. Preserve JSON formatting and numeric precision during scrubbing, restore framework responses for the vault owner, and reject semantic export and entity policies when no Stage-2 extractor is available.

  Prevent read-only agents from invoking actions that disallow tainted input even when the action declares itself a read.
