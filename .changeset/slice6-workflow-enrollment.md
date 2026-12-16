---
"@memberjunction/task-graph": minor
"@memberjunction/ng-flow-editor": minor
"@memberjunction/server": minor
---

Workflows enrollment (Slice 6):

- `@memberjunction/task-graph`: `WorkflowEnrollmentService` — `EnrollAudience` dispatches chunked `workflow.enroll` WorkQueue jobs and returns `{ BatchID, QueuedCount }`; the worker enforces `(AgentID, SubjectEntityID, SubjectRecordID, ReenrollmentKey)` dedup under `ReenrollmentPolicy` (`Once` / `Cooldown` / `Multiple`) and treats unique-constraint races as skips. Enrollment progress (`RootTaskID`, `CurrentTaskID`, `CurrentStepID`, `CurrentStepName`, `Status`, `CompletedAt`) follows the dispatcher through `WorkflowEnrollmentTaskGraphObserver` (new `TaskWaiting` frame for reached Wait/External steps). Adds `ListDeltaEnrollmentWatcher` (list-membership deltas → `EnrollmentSource = 'List'`), an EngagementEvent goal-exit hook (`'Exited Goal'` + cancellation of pending waits, honouring tracking consent), `GetStepFunnelCounts` (single `GROUP BY` on SQL providers, view fallback), and `CombineTaskGraphObservers`.
- `@memberjunction/server`: `WorkflowEnrollmentWorkHandler` for `workflow.enroll`, the EngagementEvent post-save goal-exit listener, and the enrollment observer wired into the task-graph dispatcher. New `workflow.enroll` Work Queue topic + subscription metadata.
- `@memberjunction/ng-flow-editor`: generic `FlowStepDomainPreset` extension seam (`FlowStepDomainPresetProvider` via ClassFactory + `FlowStepDomainPresetRegistry`) — presets render in the palette under their domain with token-based tints, instantiate steps of their base type with layered configuration, and show their identity on the canvas and properties panel.
