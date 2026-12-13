---
"@memberjunction/server": patch
---

Keep `prompt=select_account` (instead of forcing `prompt=consent`) for Microsoft 365 (`microsoft365`) OAuth reconnect, scope expansion, and incremental consent flows so Entra ID v2 honors tenant-wide admin consent without hitting the interactive approval wall on restricted or unverified app registrations. Preserves `prompt=consent` for Google OAuth flows.
