---
"@memberjunction/ng-shared": patch
---

`BaseDashboard` outputs no longer fail silently when no host subscribes to them (#7083). A dashboard opened from a `Custom` application nav item is hosted by the shell tab container, which subscribes to none of `BaseDashboard`'s outputs.

- `OpenEntityRecord` with no subscriber now opens the record through `NavigationService`. A host that subscribes, such as `DashboardResource` or a wrapper that binds `(OpenEntityRecord)`, still handles it alone, so the record never opens twice. A payload with a blank `EntityName` or an empty `RecordPKey` is logged as an error and opens nothing.
- `UserStateChanged` and `Interaction` with no subscriber log one console warning per dashboard instance. The user state is still not persisted in such a host.
- A destroyed dashboard runs none of these defaults, so a late or debounced emit from a closed tab neither navigates nor warns.
- The three outputs keep their public type `EventEmitter<...>`, so subclasses and test stubs can still assign a plain `EventEmitter`.
- New exported type `DashboardOpenEntityRecordEvent` for the `OpenEntityRecord` payload.
