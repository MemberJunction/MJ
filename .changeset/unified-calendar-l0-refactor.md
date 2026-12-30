---
"@memberjunction/calendar-core": patch
"@memberjunction/calendar-react": patch
"@memberjunction/display-core": patch
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-react": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-calendar": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/mobile-app": patch
---

Consolidate Data Viewing and Unified Inbox calendars onto a single canonical L0/L1 calendar stack (`@memberjunction/calendar-core`) with thin Angular (`@memberjunction/ng-calendar`, L1A) and React 19 (`@memberjunction/calendar-react`, L1R) adapters. Multi-account Inbox features (calendar sources sidebar, mini-month, conflict indicators, RSVP actions, live current-time line, loading skeleton, and Meeting Prep Dossier drawer) are strictly prop/event-gated and disabled by default so Data Viewing surfaces remain clean and 100% backwards-compatible. Eliminates duplicated calendar engines, DOM controllers, and CSS across `@memberjunction/inbox-core`, `@memberjunction/display-core`, `@memberjunction/inbox-react`, and `@memberjunction/mobile-app`, and documents the standing Lift-and-Gate anti-reinvention rule in `guides/UI_LAYERING_GUIDE.md`.
