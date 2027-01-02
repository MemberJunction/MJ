# @memberjunction/scheduling-core

## 6.3.0-edge.9

### Minor Changes

- c9e096d: Add Unified Multi-Account Availability, Governed AI Agent Scheduling Actions, and MJ Pages Public & Team Booking Links (`/book/{profile}/{event}`).
  - **Dual-DB Schema & Stored Busy Projection (`migrations/v6/` + `migrations-pg/v6/*.pg.sql`)**: Introduces 7 scheduling & booking tables (`CalendarAvailabilityAccount`, `CalendarAvailabilityProjection`, `AvailabilitySchedule`, `SchedulingHostPool`, `SchedulingHostPoolMember`, `SchedulingEventType`, `SchedulingBooking`) and extends `PublicEndpoint.ResourceType` with `'Booking'`. Maintains privacy-stripped `{ StartAt, EndAt, BusyStatus }` windows across opted-in accounts (`Both` | `PublicOnly` | `OwnerOnly`) without storing or exposing event titles or attendees.
  - **L0/L1/L1R/L3A Scheduling & Booking UI (`@memberjunction/scheduling-core`, `@memberjunction/scheduling-react`, `@memberjunction/ng-inbox-workspace`, `@memberjunction/ng-dashboards`, `@memberjunction/react-display-showcase`)**: Adds DST-safe IANA timezone & interval availability math, Owner vs Colleague privacy-projected Team Scheduling Assistant inside Unified Inbox (`?view=scheduling`), and One-on-One / Collective / Round-Robin booking widget in Angular, React 19, and React Display Showcase.
  - **Governed AI Agent Scheduling Actions & Concurrency-Safe Booking Engine (`@memberjunction/inbox-server`)**: Adds `Find Unified Availability`, `Find Mutual Meeting Times`, `Schedule Calendar Invite`, and `Reschedule or Cancel Booking` actions plus 6 Inbox scheduling Remote Operations. Enforces per-host `ConsentStatus` + `PolicyRevision`, sorted transaction-scoped DB locks (`sp_getapplock` / `pg_advisory_xact_lock`), Hold-First + Risk-Based 6-digit OTP verification, two-phase host-only calendar dispatch, async conferencing fallback, and single-use HMAC-SHA256 revision-bound manage links.
  - **Public & Team Booking Edge (`@memberjunction/server`)**: Mounts pre-auth `/book/:profile/:event` SSR booking pages and `/booking/v1/*` + `/booking/page-island.js` endpoints (strictly separate from `/meet/*`), serving anonymous slot queries exclusively from Stored Busy Projection with per-request nonce CSP, rate limiting, honeypot protection, and zero-leak slot payloads.
  - **3-Layer Testing (`IT266` + `T203`)**: Adds deterministic SQL Server & PostgreSQL integration checks (Functional, Concurrency Lock Race, Cyber/AuthZ/Consent/Zero-Leak) and MJ Explorer regression test `T203`.

### Patch Changes

- 953f32c: Remove hardcoded ICF demo fixtures from `<mj-inbox-scheduling-panel>` and wire both Unified Availability & Team Scheduler and Public & Team Booking Links (`/book`) to 100% real live MJ data via `this.ProviderToUse`, including loading skeletons, real empty states with `OpenConnectedAccountsRequested` CTA, real connected calendar discovery/enablement, colleague search with consent handling, and real `MJ: Scheduling Event Types` booking link management and live preview.
