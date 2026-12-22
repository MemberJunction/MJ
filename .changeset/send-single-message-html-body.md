---
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
---

Add optional `HTMLBody` input parameter support to the `Send Single Message` action (`__SendSingleMessage`) and its metadata definition in `metadata/actions/.actions.json`, forwarding it to `Message.HTMLBody` so providers deliver HTML content instead of treating it as plain text. Fixes #6761.
