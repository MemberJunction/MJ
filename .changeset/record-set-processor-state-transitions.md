---
"@memberjunction/record-set-processor": patch
---

Extract pure, zero-I/O state-transition functions into `RecordSetStateTransitions` and simplify `RecordSetProcessor` orchestration to delegate batch accounting, circuit-breaker evaluation, stop/cursor-hold decisions, and watermark gating.
