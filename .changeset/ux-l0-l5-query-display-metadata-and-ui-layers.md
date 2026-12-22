---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/server": minor
"@memberjunction/standards": minor
"@memberjunction/viewing-core": minor
---

Add nullable `ViewTypeID` (FK to `ViewType.ID`) and `DisplayState` (`NVARCHAR(MAX)`) columns on `MJ: Queries` (SQL Server + PostgreSQL migrations and regenerated entity classes) so Saved Queries share the canonical `IDisplayConfiguration` display model with `MJ: User Views`.

Add top-level `Gantt`, `Graph`, and `Hierarchy` entries to `metadata/view-types/.view-types.json` (13 built-in View Types) and fix `PreviewMotifs` schema drift across `Cards`, `Timeline`, `Map`, `Calendar`, and `Chart`, with unit tests verifying all 13 entries and motif sanitization.

Add the `User Views Search` `MJ: Entity Documents` entry (`templates/mj-user-views-search.njk`) and enrich `templates/mj-queries-search.njk` to index `Category`, `ViewType`, `DisplayState`, and `QueryFields`.

Extend `@memberjunction/standards` `ui-layers` check to support the `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`/`L1A`/`L1R`/`L1RN`, `L2`/`L2A`/`L2R`/`L2RN`, `L3`/`L3A`/`L3R`/`L3RN`, `L4A`/`L4R`, `L5A`/`L5R`/`L5RN`) while preserving backward compatibility with legacy `runtime`/`widgets`/`surface`/`shell` labels, and add optional per-subpath `"mjUILayerExports"` enforcement with comprehensive unit tests.
