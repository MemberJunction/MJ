# `@memberjunction/pii-protection`

Standalone, zero-dependency, browser/Node/Edge-isomorphic TypeScript PII detection, redaction, reversible coreference-preserving pseudonymization, bounded-holdback streaming re-hydration, and structured payload scrubbing engine.

## Highlights

- **Zero Runtime Dependencies:** Zero `@memberjunction/*` dependencies, zero external npm packages, zero `node:*` imports. Runs identically in Node 18+, modern browsers, and Edge workers.
- **Stage 1 Deterministic Engine (`< 2 ms`, `$0`, ReDoS-Safe):** 16 linear-time recognizers with mathematical checksum validation (Luhn + IIN/BIN credit cards, CMS NPI Luhn-80840, IBAN ISO-7064 Mod-97, ABA routing, SSA SSN/ITIN/EIN, email, phone, IP, passport, driver license, API keys, JWTs, bearer tokens, PEM private keys). Custom recognizers added via `AdditionalRecognizers` or `RegisterRecognizer(...)` are automatically enabled whenever `EntityTypes` is not explicitly overridden, without triggering Stage-2 semantic extraction.
- **Offset-Preserving Normalization & Immunity:** Maps normalized text (`\r\n`, full-width digits, Unicode dashes, zero-width characters) back to exact UTF-16 offsets in the original string without corrupting astral surrogate pairs; treats JSON string escapes (`\n`, `\r`, `\t`, `\b`, `\f`, `\uXXXX` across single- and multi-level serialized JSON) as clean token boundaries so nested serialized JSON payloads redact without corrupting JSON syntax; preserves RFC-4122 UUIDs and validated `[[PII:...]]` / `[REDACTED_...]` / `[HASH:...]` markers (overlap-discard, rejecting forged markers containing raw PII — note that any span overlapping an RFC-4122 UUID, such as `jane+<uuid>@example.com`, is treated as immune), and exempts allow-listed terms via exact full-containment matching (so allow-listing a brand/venue like `'Canopy'` or `'Betty'` never suppresses larger spans such as `'ops@canopy.com'` or `'Betty Smith'`).
- **Stage 2 Pluggable Decision Model Seam (`IPIIDecisionModel`):** Selective escalation for ambiguous candidates and semantic/PHI NER, Skyfall single-token logprob math (`ComputeBinaryLogprobDecision`), snippet sanitization, verbatim string anchoring, asymmetric high-confidence no-veto safety floor, bounded timeouts, circuit breaker, and `FailClosed` / `FallbackToStage1` modes. **Note:** Explicit synchronous APIs (`DetectSync`, `RedactSync`) are **Stage-1 only** — use the async `Detect` / `Redact` / `DetectBatch` / `RedactBatch` / `ScrubStructured` APIs whenever semantic/PHI detection or `FailClosed` Stage-2 enforcement is required.
- **Extensible Operator Registry & `PIIVault`:** Built-in `redact`, `mask` (Unicode-aware), `hash` (pure-TS synchronous SHA-256), `replace`, and reversible `pseudonymize` (`[[PII:TYPE_N]]`, automatically reserving pre-existing placeholders to prevent collisions) operators, plus `PIIRedactionOperatorRegistry` for custom domain plugins.
- **Bounded-Holdback Streaming Re-hydration (`PIIStreamingRehydrator`):** Restores `[[PII:TYPE_N]]` placeholders split across arbitrary SSE chunks without stalling ordinary Markdown brackets.
- **Cycle-Safe Batched Structured Scrubber (`ScrubStructuredPayload`):** Walks arbitrary JSON/object graphs in two passes, derives context words from camelCase/snake_case (and numbered like `Phone1`) field names, scans string leaves and (by default via `ScanNumericLeaves`) 7+ digit integer `number`/`bigint` leaves (left-padding 7–8 digit numeric SSN/ITIN/ABA routing values to 9 digits when field-name context matches, while preserving unmatched numeric types), honors glob `AllowPaths` and unconditional `ForceRedactPaths` (`ForceRedactPaths` always overrides `AllowPaths`), skips UUIDs by default, and batches detection into a single `DetectBatch()` call. Ordinary acyclic trees are **never** node-capped by default (`MaxNodes` omitted bounds only repeat expansions of already-visited shared objects via `DEFAULT_MAX_STRUCTURED_REPEAT_EXPANSIONS`; pass a finite `MaxNodes` to bound total object/array visits per pass, or `MaxNodes: Infinity` for unlimited traversal). Any depth, node/repeat-budget, or lossy forced-redaction truncation is surfaced explicitly via `Truncated: boolean` and `TruncatedPaths: string[]`. Object property keys and other non-string values (`boolean`, `Date`, `RegExp`, floats, small numbers) are not scanned automatically — configure `ForceRedactPaths` for unconditional redaction of such fields.

## Quick Start

```typescript
import { PIIProtectionEngine, PIIStreamingRehydrator } from '@memberjunction/pii-protection';

const engine = new PIIProtectionEngine();

// Synchronous Stage-1 redaction (< 2 ms)
const redacted = engine.RedactSync('Email jane.doe@example.org or SSN 123-45-6789');

// Reversible pseudonymization + streaming re-hydration
const pseudo = await engine.Redact('Contact jane.doe@example.org about account 4111-1111-1111-1111', {
    Mode: 'pseudonymize',
});

const rehydrator = engine.CreateStreamingRehydrator(pseudo.Vault!);
const output = rehydrator.Push(pseudo.RedactedText) + rehydrator.Flush();
```
