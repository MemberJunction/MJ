# Integration Dashboard

The Integration dashboard is a 4-tab Angular application built as custom MJ resource components on the composable Card Grid dashboard architecture.

## Tab Overview

| Tab | Component | Purpose |
|-----|-----------|---------|
| **Overview** | `OverviewComponent` | Composable Card Grid command center with 5 header KPI cards and 8 standalone `BaseDashboardPart` widgets |
| **Integrations** | `ConnectionsComponent` | Compact connection directory (Cards/Table toggle), wizard, and 4-subtab detail view (Entity Maps, Schema/Drift/Actions, Schedules, Tuning & Settings) |
| **Activity** | `ActivityComponent` | Unified Activity & Telemetry workspace (`All Runs` and `Connector Telemetry` modes) with 4-tab Run Inspector (`Entities`, `Telemetry`, `API Logs`, `Live Tail`) and Share Preview |
| **Schedules** | `SchedulesComponent` | Fleet-wide Sync and Discovery schedule matrix backed by `MJ: Scheduled Jobs`, dynamic-lane 24-hour timeline, and shared schedule drawer |

## Architecture

```
┌──────────────────────────────────────────────────────┐
│                 IntegrationModule                    │
│                                                      │
│  ┌─────────────┐  ┌──────────────┐                   │
│  │  Overview   │  │ Integrations │                   │
│  │  (tab 1)    │  │  (tab 2)     │                   │
│  └─────────────┘  └──────────────┘                   │
│  ┌─────────────┐  ┌──────────────┐                   │
│  │  Activity   │  │  Schedules   │                   │
│  │  (tab 3)    │  │  (tab 4)     │                   │
│  └─────────────┘  └──────────────┘                   │
│                                                      │
│  ┌──────────────────────────────────────────────┐    │
│  │          IntegrationDataService              │    │
│  │  ┌──────────────────────────────────────┐    │    │
│  │  │     GraphQLIntegrationClient         │    │    │
│  │  └──────────────────────────────────────┘    │    │
│  └──────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────┘
```

## Overview

The default landing tab uses `<mj-dashboard-editor>` in `card-grid` mode backed by the `Integrations Overview` dashboard metadata:

- **Header Metric Strip** — 5 live clickable KPI cards: Active Connections, Records Synced, Success Rate, Running / Queued, and Avg Sync Duration
- **Composable Widgets** — 8 standalone compiled `BaseDashboardPart` widgets (`IntegrationKpiSummaryWidget`, `IntegrationHealthGridWidget`, `IntegrationRecentActivityWidget`, `IntegrationSyncVolumeWidget`, `IntegrationScheduleTimelineWidget`, `IntegrationDriftAlertsWidget`, `IntegrationConnectorHealthWidget`, `IntegrationActiveOpsWidget`) backed by a shared `IntegrationOverviewDataService`

## Integrations (Connections)

Card grid layout for managing integration connections:

- **Connection Cards** — Icon, name, status badge, credential info (masked), entity map count, test/configure/sync actions
- **New Connection Wizard** (4-step modal):
  1. Choose Integration — searchable card grid of available integrations
  2. Configure — connection name, company selector, credential picker
  3. Test — connection test with success/error feedback
  4. Quick Setup — toggle discovered objects, auto-create entity maps

## Activity

Filterable sync history with drill-down:

- **Filter Bar** — Status pills, integration dropdown, date range pills, search
- **Summary Strip** — Total runs, successful, failed, records processed
- **Split View** (70/30):
  - Run list with expandable inline entity breakdown
  - Detail panel with entity stats + watermarks tab
- **Error Log** — Dark monospace panel for error details

## Schedules

Per-integration schedule management:

- **24-Hour Timeline** — Visual timeline showing scheduled sync points per integration
- **Schedule Cards** — Toggle enable/disable, schedule type (Manual/Interval/Cron):
  - Interval presets: 5m, 15m, 30m, 1h, 6h, 12h, 24h
  - Cron expression input with human-readable description
  - Common cron presets
- **Lock Status** — Shows if sync is currently running
- **Save/Run Now** — Save schedule changes, trigger immediate sync

### Database Fields

Schedule metadata on CompanyIntegration:
- `ScheduleEnabled`, `ScheduleType`, `ScheduleIntervalMinutes`, `CronExpression`
- `NextScheduledRunAt`, `LastScheduledRunAt`
- `IsLocked`, `LockedAt`, `LockedByInstance`, `LockExpiresAt`

## IntegrationDataService

Injectable Angular service that aggregates data loading:

| Method | Description | Data Source |
|--------|-------------|-------------|
| `LoadIntegrationSummaries()` | All integrations with health | RunViews on multiple entities |
| `LoadSchedules()` | Schedule metadata per integration | RunView on Company Integrations |
| `LoadEntityMapCounts()` | Entity map counts per integration | RunView with client-side aggregation |
| `LoadWatermarks(id)` | Sync watermarks for an integration | RunView on Sync Watermarks |
| `LoadRecentRuns(count)` | N most recent runs | RunView on Company Integration Runs |
| `LoadDailyRecordCounts(days)` | Daily sync counts | RunView with date aggregation |
| `ComputeKPIs(summaries)` | Dashboard KPIs | Client-side aggregation |
| `RunSync(id)` | Trigger manual sync | RunSyncAction via Actions |
| `DiscoverObjects(id)` | External objects | GraphQLIntegrationClient |
| `DiscoverFields(id, obj)` | External fields | GraphQLIntegrationClient |
| `TestConnection(id)` | Connection test | GraphQLIntegrationClient |
| `ResolveIntegrationIcon(name)` | Icon resolution | Shared regex-based icon map |

## Application Registration

Registered in `metadata/applications/.integrations-application.json`:

```json
{
    "DefaultNavItems": [
        { "Label": "Overview", "DriverClass": "IntegrationOverview", "isDefault": true },
        { "Label": "Pipelines", "DriverClass": "IntegrationPipelines" },
        { "Label": "Connections", "DriverClass": "IntegrationConnections" },
        { "Label": "Activity", "DriverClass": "IntegrationActivity" },
        { "Label": "Schedules", "DriverClass": "IntegrationSchedules" }
    ]
}
```

Each component is registered with `@RegisterClass(BaseResourceComponent, 'DriverClassName')`.
