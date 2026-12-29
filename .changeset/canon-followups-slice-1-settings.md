---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ai-agents": minor
"@memberjunction/clustering-engine": minor
"@memberjunction/core-actions": minor
"@memberjunction/integration-test-suite": minor
---

Retire the seven unused `canon.autonomy.*` Knowledge Hub application settings via `deleteRecord`, seed all active runtime `canon.*` switches and limits with defaults and operator documentation, move the remaining hard-coded limits (`canon.learning.maxDreamSampleScanRows`, `canon.memoryTools.maxCallsPerTurn`, `canon.nearDuplicate.maxDirectDbscanConcepts`, `canon.nearDuplicate.maxSharedTokenFrequencyRatio`) into settings that report cap hits (clamping code overrides downward only and preserving the 50-concept shared-token floor), and add seed-to-code parity tests.

### Retired `canon.autonomy.*` Key Mapping
- `canon.autonomy.policyApprovalEnabled` → replaced by per-graph `MJ: Graph Decision Classes` (`Mode`, subject to D32 hard floors; no host-wide auto-approval flag).
- `canon.autonomy.aiReviewerApprovalEnabled` → replaced by per-graph `MJ: Graph Decision Classes` (`Mode`) and AI reviewer calibration (`canon.autonomySuggestion.minDecisionCount`, `canon.autonomySuggestion.minAgreementRate`).
- `canon.autonomy.randomHoldoutEnabled` → `canon.randomHoldout.enabled` (with `canon.randomHoldout.rate`).
- `canon.autonomy.dreamingEnabled` → `canon.learning.dreamingEnabled` (with `canon.learning.maxDreamCycleCostUSD`, `canon.learning.maxDreamSampleScanRows`).
- `canon.autonomy.harnessRefinerEnabled` → `canon.learning.harnessRefinerEnabled`.
- `canon.autonomy.contextResolverEnabled` → `canon.contextResolver.enabled` (and `MJ_CANON_CONTEXT_RESOLVER_ENABLED`).
- `canon.autonomy.retrospectiveProposalsEnabled` → `canon.retrospective.enabled`.
