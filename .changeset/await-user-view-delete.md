---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
---

Await the base `Delete()` in `MJUserViewEntityExtended.Delete()` and the root category `Save()` in `MJAIPromptEntityServer.createRootTemplateCategory()`. Both tested the returned Promise, which is always truthy, so a view delete resolved before the server had deleted the row (and reported success when the delete failed), and a failed root Template Category save was recorded as created.
