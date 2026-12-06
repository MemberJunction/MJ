---
"@memberjunction/ai-agents": patch
---

Thread the `options.Now` clock from `BaseWorkSurfaceSource.SyncForUserPreference` into `ListChanges` across work surface drivers (`TeamsChatSurface`, `SlackSurface`, `MicrosoftMailSurface`, `MicrosoftCalendarSurface`, and `GoogleCalendarSurface`) so initial lookback windows and sync watermarks are computed deterministically instead of reading wall-clock time.
