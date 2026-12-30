---
"@memberjunction/ui-primitives-core": minor
"@memberjunction/display-core": minor
"@memberjunction/display-react": minor
"@memberjunction/react-runtime": minor
"@memberjunction/react-linter": minor
---

Harden the TSX component linter, Gate G8 type contract, runtime standard-prop auto-forwarding, and display/primitive catalog parity:

- **TSX type contract (`@memberjunction/react-linter`)**: Emit `EntityRow_*` and `QueryRow_*` as type aliases (fixing `DisplayRecord` assignability without casts), translate inline object types and `Record<K, any|unknown>` cleanly, forbid explicit `any` via `no-explicit-any` (under Gate G8 and Babel fallback), stop emitting ambient `declare const` for React component dependencies, discriminate `MJRunViewResult`/`MJRunQueryResult` on `Success`, require `@runtime` query parameters, narrow `EntityName`/`ViewName`/`QueryName` on viewers and `ExecuteView`/`ExecuteQuery`, and narrow empty `components` to `{}`.
- **Linter rules & TSX AST awareness (`@memberjunction/react-linter`)**: Add `display-field-validation` (L0 `VIEW_TYPE_CONFIG_SCHEMAS`-driven), `viewer-requires-utilities`, and `no-explicit-any`; add `Unwrap` across AST rules so TypeScript casts and assertions never hide violations; expand `RunQuery` validation to `ExecuteQuery` and calendar-rollover date checks; extend `required-queries-not-called` and `validateDataRequirements` to `ExecuteView`/`ExecuteQuery`/`UserViewViewer`/`QueryViewer`; and remove the obsolete `prop-state-sync` and `saved-user-settings-pattern` rules.
- **Runtime prop auto-forwarding (`@memberjunction/react-runtime`)**: Automatically forward `utilities`, `styles`, pre-`RegisterMethod` `callbacks`, `primitives`, `displays`, and recursively wrapped `components` to child React components with ref-cached stable wrapper identity, while letting explicit child props win and passing pure-TS utilities through untouched. Wire `PageSize` into `UserViewViewer` grid config and remove dead `ShowParameterInputs` from `MJQueryViewerProps`.
- **Zero-drift catalog alignment (`@memberjunction/ui-primitives-core`, `@memberjunction/display-core`, `@memberjunction/display-react`)**: Add `SparklineValues` to `StatTile`, add `selectionMode` and `allowMultiSelect` to the `Grid` display schema and defaults, remove unwired dead render slot props (`RenderCell`, `RenderEvent`, `RenderTag`, `RenderNode`), align `RowProps`/`RovingGroupProps`/`MJDisplayWidgetProps`/`MJDisplayDataViewerProps`/`MJDisplayUserViewViewerProps`/`MJDisplayQueryViewerProps`, and lock every parity boundary in automated tests.
- **Metadata component typing**: Align `metadata/components/code/generic/entity-data-grid.tsx` event payloads (`onLoadError`, `onFilterChanged`) with its component spec.
