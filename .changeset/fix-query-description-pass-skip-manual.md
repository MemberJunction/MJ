---
"@memberjunction/core-entities-server": patch
---

Skip human-authored (`DetectionMethod = 'Manual'`) query fields and parameters in `WriteExtractedChildRows` undescribed lists and `RunDescriptionPass`, so intentionally `null` manual descriptions (such as `GetConversationComplete` in `metadata/queries`) are not overwritten by the LLM description pass during metadata sync pushes.
