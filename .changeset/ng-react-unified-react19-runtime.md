---
"@memberjunction/react-runtime": minor
"@memberjunction/ng-react": minor
---

Unify `@memberjunction/ng-react` onto the host's bundled React 19 + ReactDOM 19 + lazy `@babel/standalone` runtime instead of downloading React 18.2.0 UMD scripts from CDN, eliminating React #31/#321 dual-instance crashes when dynamic JSX/TSX components render host-injected `props.primitives` and `props.displays`.

- Preserves UMD plugin library compatibility via own-property `createRoot`, `createRoot`-backed `render` (with post-commit callback timing) / `unmountComponentAtNode`, and a fiber-walking `findDOMNode` shim for popup positioning around custom components.
- Upgrades the shipped `antd` `ComponentLibrary` catalog entry (`metadata/component-libraries/.component-libraries.json` + SQL Server / PostgreSQL migrations) from `5.20.2` to `5.29.3` so `antd`'s Fragment unwrapping works on both React 19 (`Symbol.for('react.transitional.element')`) and React 18.2 (`Symbol.for('react.element')`).
- **Note on legacy disabled libraries:** `MUI 5.15.2` (marked `Disabled` in `ComponentLibrary` metadata) reads React 18 internals removed in React 19 and will fail to render if an older stored component explicitly requests it.
