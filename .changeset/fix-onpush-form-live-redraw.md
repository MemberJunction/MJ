---
"@memberjunction/ng-base-forms": patch
---

Fix `ChangeDetectionStrategy.OnPush` custom form panels not redrawing after live updates from another session, manual record refreshes, or time-travel version previews. `FormPanelSlotComponent` and `FormFieldPanelSlotComponent` now resolve each mounted panel's own `ChangeDetectorRef` from `ref.injector` and mark it for check before running host change detection, and `MjFoldedSubtypeSectionComponent` and `AngularFormDetailContributionDriver` use the same mounted-component `ChangeDetectorRef` resolution helper.
