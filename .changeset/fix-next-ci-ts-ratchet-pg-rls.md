---
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-conversations": patch
---

Fix TypeScript mock typing (`TS2352`) in `notetaker-studio-resource-live-agent.test.ts`, add a dedicated DOM spec for `RealtimeCardItemComponent` (`realtime-card-item.component.dom.test.ts`) to strengthen Generic Angular DOM test coverage, and temporarily toggle `NO FORCE ROW LEVEL SECURITY` around DDL in `V202612091045__v6.3.x__Notetaker_Live_Call_Agent.pg.sql` so unprivileged managed-host owners (`NOBYPASSRLS`) can apply the migration cleanly while preserving `FORCE ROW LEVEL SECURITY` afterwards.
