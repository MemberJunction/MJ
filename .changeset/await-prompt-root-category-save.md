---
"@memberjunction/core-entities-server": patch
---

Await the root Template Category `Save()` in `MJAIPromptEntityServer.createRootTemplateCategory()`. It tested the returned Promise, which is always truthy, so a failed save was recorded as the root category.
