---
"@memberjunction/ai-prompts": patch
---

Prevent rate-limit (429) and quota (`NoCredit`, `insufficient_quota`, `quota_exceeded`) failover from silently routing `SelectionStrategy='Specific'` prompts to unlisted `power-match-fallback` models or vendors, and record unlisted fallback usage in `ModelSelection` / `FailoverErrors` when a non-429/non-quota failover lands on one (#6402).
