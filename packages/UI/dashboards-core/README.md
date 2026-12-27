# @memberjunction/dashboards-core

Framework-agnostic **L0 runtime** (`mjUILayer: "runtime"`) for MemberJunction dashboards — shared across Angular (`@memberjunction/ng-dashboard-viewer`), React Native / Expo (`MobileApp`), Electron (`DesktopApp`), and Node/headless tests.

## Entrypoints

- **`@memberjunction/dashboards-core`** — 100% pure TypeScript, zero `@angular/*`, zero DOM, zero runtime `golden-layout` import. Safe for Node, Vitest, React Native, and Hermes.
  - **Card Grid layered layout engine**: `ResolveLayeredCardGridLayout` (`roleLayouts` priority + deterministic normalized UUID tie-breaking, flat `userOverrides`, locked placement protection, `addedPlacements`), `ApplyCardGridPlacementOverride`, `AddCardGridUserWidget`, `AddCardGridUserPart`, `UpdateCardGridUserPlacementConfig`, `RemoveCardGridUserWidget`, `ResetCardGridToDefault`, `ValidateCardGridLayout` (Gate G11), `UserInfoEngine` override persistence, and direct-manipulation geometry/rebalancing math.
  - **Golden Layout pure model & tree editor**: `CreateDefaultGoldenLayoutConfig`, `ExtractPanelsFromLayout`, `FindPanelInLayout`, `InsertPanel`, `RemovePanelFromLayout`, `MovePanel`, `ResizePanel`, `SimplifyLayout`, `FindPanelPath`, `DescribePath`.
  - **Cross-platform `UIConfigDetails` codec**: `BuildDashboardConfig`, `ParseDashboardConfig`, `ReadDashboardPanelSpecs` (supporting both Golden Layout and layered Card Grid configs).
  - **Layout miniature preview**: `BuildDashboardLayoutPreview` for both Golden Layout and Card Grid.
  - **Part-type registry**: `VIEW_PART_TYPE_ID`, `QUERY_PART_TYPE_ID`, `ARTIFACT_PART_TYPE_ID`, `WEB_URL_PART_TYPE_ID`, `COMPONENT_PART_TYPE_ID`, `KindFromPartType`, `PartTypeIdForKind`, `IsBuiltInDataViewPartType`, `DashboardPartTypeRegistry`.
  - **Dashboard properties, input mappings & wires**: `DashboardPropertyResolver`, `ResolvePartInputs`, `ValidateDashboardBindings`, `PartInputsEditor`.
- **`@memberjunction/dashboards-core/golden-layout-dom`** — Optional, pure-JS (zero Angular) Golden Layout 2.x DOM adapter (`GoldenLayoutDomHost`, `BuildStackPartActions`, `LabelStackPartActions`). Requires the optional `golden-layout` peer dependency only when imported by web/Electron hosts.

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE).
