---
"@memberjunction/integration-test-suite": patch
---

New deterministic, zero-LLM integration test IT234 (Agent Relationship Mapping): a Flow parent reaches a scripted specialist through its `MJ: AI Agent Relationships` row. RM1 checks that `{"*": "*"}` passes the whole payload in, that `merge: "replace"` removes the dependency the specialist dropped while keeping the spec's other keys, and that a `[]` target appends. RM2 checks that a payload without a spec fails the specialist's starting validation and that the parent's Sub-Agent step records why.
