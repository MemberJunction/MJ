# @memberjunction/pii-local-gliner

## 6.3.0-edge.9

### Patch Changes

- @memberjunction/pii-protection@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 50ae12a: Fix two pre-existing `next` CI checks: wait for the post-check policy refresh to complete before asserting manual `UpdateCheck` in `desktop-hardening-cs2.test.ts`, and remove unused internal `@memberjunction/*` `peerDependencies` from `@memberjunction/pii-local-gliner` and `@memberjunction/pii-presidio` so `check:peer-deps` passes.
- cab949c: Protect prompt messages and agent action outputs with opt-in PII redaction, pseudonymization or blocking. Restore authorized responses and streams while keeping prompt-run logs scrubbed. Add export and post-permission MCP and A2A scrubbing, optional Presidio and local GLiNER detectors, and a DBAutoDoc advisor that reports aggregate findings and proposes field protection settings.

  Carry protection across delegated agents, summary and naming prompts, nested templates, and inherited configurations. Preserve JSON formatting and numeric precision during scrubbing, restore framework responses for the vault owner, and reject semantic export and entity policies when no Stage-2 extractor is available.

  Prevent read-only agents from invoking actions that disallow tainted input even when the action declares itself a read.

- Updated dependencies [eb9c69d]
- Updated dependencies [cd5a96a]
- Updated dependencies [cf585f9]
- Updated dependencies [cab949c]
  - @memberjunction/pii-protection@6.3.0-edge.8
