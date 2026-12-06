---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ai-agents": minor
"@memberjunction/clustering-engine": minor
"@memberjunction/core-actions": minor
"@memberjunction/integration-test-suite": minor
---

Retire the seven unused `canon.autonomy.*` Knowledge Hub application settings, seed all active runtime `canon.*` switches and limits with defaults and operator documentation, move the remaining hard-coded limits (`canon.learning.maxDreamSampleScanRows`, `canon.memoryTools.maxCallsPerTurn`, `canon.nearDuplicate.maxDirectDbscanConcepts`, `canon.nearDuplicate.maxSharedTokenFrequencyRatio`) into settings that report cap hits, and add seed-to-code parity tests.
