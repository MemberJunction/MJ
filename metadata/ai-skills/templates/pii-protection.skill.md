# PII Protection & Privacy Skill

Use these four security actions whenever handling text, documents, exports, or structured entity records that may contain Personally Identifiable Information (PII), Protected Health Information (PHI), payment data, or credentials.

## Actions & When to Use Them

1. **Detect PII** — Non-destructive classification scan (`sideEffectLevel: read`).
   - Returns `HasPII`, `Findings` (offsets, entity types, scores, recognizers — **never** raw PII strings), `EntityCounts`, and `HighestRiskScore`.
   - Use first to assess whether a payload contains sensitive data before deciding how to process or route it.

2. **Redact Text** — Transform free text using either `Mode` (`redact`, `mask`, `hash`, `replace`, `pseudonymize`, or a custom registered mode) or a platform `RedactionModeID` (`MJ: Redaction Modes`).
   - Use `redact` (default) for compliance logs, irreversible storage, or external sharing.
   - Use `mask` for support displays (`***-**-6789`, `j***@example.org`).
   - Use `hash` for deterministic cross-record correlation without plaintext exposure.
   - Use `pseudonymize` when downstream reasoning needs coreference (`[[PII:PERSON_1]]`) and an authorized caller may later restore values via `VaultID`.

3. **Scrub Structured Data** — Recursively scrub JSON objects or arrays in a single batched pass.
   - Preserves RFC-4122 UUIDs by default (`SkipUUIDValues: true`).
   - Supports `AllowPaths` (e.g., `['*.ID', 'metadata.*']`) and unconditional `ForceRedactPaths` (e.g., `['applicant.ssn']`), plus `Mode` or `RedactionModeID`.

4. **Rehydrate Redacted Text** — Strictly permission-gated restoration of `[[PII:TYPE_N]]` placeholders using `VaultID`.
   - Refused automatically in multi-user rooms (`AUDIENCE_UNSUPPORTED`) and on tainted agent trajectories (`disallowWhenTainted: true`).
   - Only succeeds for the vault's `OwnerUserID` or an authorized vault-admin role while the vault is unexpired.
   - Use `AllowedEntityTypes` whenever only a subset (e.g., `['PERSON']`) should be restored while keeping high-risk identifiers (`US_SSN`, `CREDIT_CARD`) redacted.

## Privacy Hygiene Rules
- Never echo raw SSNs, payment card numbers, or credentials back into logs, summaries, or untrusted channels.
- Prefer irreversible modes (`redact`, `mask`, `hash`, `replace`) unless restoration is strictly required for the authorized user.
