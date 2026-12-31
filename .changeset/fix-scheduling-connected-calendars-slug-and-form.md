---
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Fix Scheduling tab connected calendar availability, default profile slug derivation, and Create Booking Link form layout and bindings:
- Automatically include active connected M365/Google calendars from `MJ: User Connected Accounts` (and active calendar `MJ: Inbox Accounts`) in Unified Availability with live privacy-stripped free/busy fallback and best-effort busy-only projection when no projection rows exist yet.
- Prefer the user's display name (`SanitizeBookingSlug(name)`) over email local-part in `DeriveDefaultProfileSlug`.
- Fix Duration `<select>` default selection binding (`30 minutes`), make the Create Booking Link form grid wrap cleanly without right-edge clipping, and harden Host Pool lookup/reuse and save error reporting.
