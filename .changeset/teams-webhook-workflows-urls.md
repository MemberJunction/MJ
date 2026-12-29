---
"@memberjunction/core-actions": patch
---

Teams Webhook action: accept Teams Workflows webhook URLs (`*.environment.api.powerplatform.com`) and treat `202 Accepted` as success. Retired Office 365 connector URLs (`webhook.office.com`) are now rejected; Microsoft disabled them in May 2026. Message bodies are unchanged: `Card` sends an Adaptive Card and `Message` sends a MessageCard, which Workflows accepts without buttons.
