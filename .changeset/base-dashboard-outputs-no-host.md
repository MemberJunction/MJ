---
"@memberjunction/ng-shared": patch
---

`BaseDashboard` outputs no longer fail silently when no host subscribes to them (#7083). A dashboard opened from a `Custom` application nav item is hosted by the shell tab container, which subscribes to none of `BaseDashboard`'s outputs.

- `OpenEntityRecord` with no subscriber now opens the record through `NavigationService`. A host that subscribes, such as `DashboardResource` or a wrapper that binds `(OpenEntityRecord)`, still handles it alone, so the record never opens twice. A destroyed dashboard does not navigate. A payload without `EntityName` and `RecordPKey` is logged as an error.
- `UserStateChanged` and `Interaction` with no subscriber log one console warning per dashboard instance. The user state is still not persisted in such a host.
- New exported type `DashboardOpenEntityRecordEvent` for the `OpenEntityRecord` payload.
