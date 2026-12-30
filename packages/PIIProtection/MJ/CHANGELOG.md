# @memberjunction/pii-protection-mj

## 6.3.0-edge.8

### Minor Changes

- cd5a96a: Add the platform-wide `MJ: Redaction Modes` plugin architecture, `@memberjunction/pii-protection-mj` bridge package, four first-class PII Core Actions (`Detect PII`, `Redact Text`, `Rehydrate Redacted Text`, `Scrub Structured Data`) with declarative actions/skill/prompt metadata, automated Knowledge Hub Feature Pipeline PII scrubbing (spec, engine, and visual builder + config UI), `ContentPipeline` `ScrubPIIStage`, and `.mjdiag` Diagnostics Stage-2 PII scrubbing.

### Patch Changes

- cab949c: Protect prompt messages and agent action outputs with opt-in PII redaction, pseudonymization or blocking. Restore authorized responses and streams while keeping prompt-run logs scrubbed. Add export and post-permission MCP and A2A scrubbing, optional Presidio and local GLiNER detectors, and a DBAutoDoc advisor that reports aggregate findings and proposes field protection settings.

  Carry protection across delegated agents, summary and naming prompts, nested templates, and inherited configurations. Preserve JSON formatting and numeric precision during scrubbing, restore framework responses for the vault owner, and reject semantic export and entity policies when no Stage-2 extractor is available.

  Prevent read-only agents from invoking actions that disallow tainted input even when the action declares itself a read.

- Updated dependencies [d0ba4d4]
- Updated dependencies [7e0a44c]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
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
- Updated dependencies [93dde1b]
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
- Updated dependencies [f226e57]
- Updated dependencies [07f701b]
- Updated dependencies [b3db50e]
- Updated dependencies [a44b618]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [cd5a96a]
- Updated dependencies [cf585f9]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [0d53669]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/ai-prompts@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/aiengine@6.3.0-edge.8
  - @memberjunction/pii-protection@6.3.0-edge.8
  - @memberjunction/encryption@6.3.0-edge.8
