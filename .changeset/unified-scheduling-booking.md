---
"@memberjunction/codegen-lib": minor
"@memberjunction/core-entities": minor
"@memberjunction/scheduling-core": minor
"@memberjunction/scheduling-react": minor
"@memberjunction/inbox-server": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/react-display-showcase": minor
"@memberjunction/integration-test-suite": minor
---

Add Unified Multi-Account Availability, Governed AI Agent Scheduling Actions, and MJ Pages Public & Team Booking Links (`/book/{profile}/{event}`).

- **Dual-DB Schema & Stored Busy Projection (`migrations/v6/` + `migrations-pg/v6/*.pg.sql`)**: Introduces 7 scheduling & booking tables (`CalendarAvailabilityAccount`, `CalendarAvailabilityProjection`, `AvailabilitySchedule`, `SchedulingHostPool`, `SchedulingHostPoolMember`, `SchedulingEventType`, `SchedulingBooking`) and extends `PublicEndpoint.ResourceType` with `'Booking'`. Maintains privacy-stripped `{ StartAt, EndAt, BusyStatus }` windows across opted-in accounts (`Both` | `PublicOnly` | `OwnerOnly`) without storing or exposing event titles or attendees.
- **L0/L1/L1R/L3A Scheduling & Booking UI (`@memberjunction/scheduling-core`, `@memberjunction/scheduling-react`, `@memberjunction/ng-inbox-workspace`, `@memberjunction/ng-dashboards`, `@memberjunction/react-display-showcase`)**: Adds DST-safe IANA timezone & interval availability math, Owner vs Colleague privacy-projected Team Scheduling Assistant inside Unified Inbox (`?view=scheduling`), and One-on-One / Collective / Round-Robin booking widget in Angular, React 19, and React Display Showcase.
- **Governed AI Agent Scheduling Actions & Concurrency-Safe Booking Engine (`@memberjunction/inbox-server`)**: Adds `Find Unified Availability`, `Find Mutual Meeting Times`, `Schedule Calendar Invite`, and `Reschedule or Cancel Booking` actions plus 6 Inbox scheduling Remote Operations. Enforces per-host `ConsentStatus` + `PolicyRevision`, sorted transaction-scoped DB locks (`sp_getapplock` / `pg_advisory_xact_lock`), Hold-First + Risk-Based 6-digit OTP verification, two-phase host-only calendar dispatch, async conferencing fallback, and single-use HMAC-SHA256 revision-bound manage links.
- **Public & Team Booking Edge (`@memberjunction/server`)**: Mounts pre-auth `/book/:profile/:event` SSR booking pages and `/booking/v1/*` + `/booking/page-island.js` endpoints (strictly separate from `/meet/*`), serving anonymous slot queries exclusively from Stored Busy Projection with per-request nonce CSP, rate limiting, honeypot protection, and zero-leak slot payloads.
- **3-Layer Testing (`IT266` + `T203`)**: Adds deterministic SQL Server & PostgreSQL integration checks (Functional, Concurrency Lock Race, Cyber/AuthZ/Consent/Zero-Leak) and MJ Explorer regression test `T203`.
