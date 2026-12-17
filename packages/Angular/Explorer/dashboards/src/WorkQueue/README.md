# Work Queue Dashboard

Angular operator dashboard components for MemberJunction Work Queue monitoring, dead-letter triage, and ordered partition management (`@memberjunction/ng-dashboards`).

## Components & Primitives Adoption

- **Overview (`WorkQueueOverviewComponent`)**: Summarizes queue totals (`Pending`, `In Flight`, `Dead-Lettered`, `Blocked Keys`) inside `<mj-surface>` + four `<mj-stat-tile>` cards, groups per-transport subscription tables inside `<mj-card>`, and renders driver, FIFO, and status pills using `<mj-badge>`.
- **Dead Letters (`WorkQueueDeadLettersComponent`) & Partitions (`WorkQueuePartitionsComponent`)**: Render failure-reason and partition-condition statuses (`Blocked`, `InFlight`, `Idle`) using `<mj-badge>` with semantic `--mj-status-*` tones.
- **Shell**: `WorkQueueDashboardComponent` extends `BaseDashboard` (`BaseResourceComponent`), exposes agent context/tools, and inherits `NotifyLoadComplete()`.
