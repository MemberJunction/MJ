---
"@memberjunction/react-runtime": patch
"@memberjunction/ng-react": patch
---

Unify `@memberjunction/ng-react` onto the host's bundled React 19 + ReactDOM 19 + lazy `@babel/standalone` runtime instead of downloading React 18.2.0 UMD scripts from CDN, eliminating React #31/#321 dual-instance crashes when dynamic JSX/TSX components render host-injected `props.primitives` and `props.displays` while preserving UMD plugin library compatibility (including `antd@5.20.2` via own-property `createRoot` + `createRoot`-backed `render`/`unmountComponentAtNode` shims).
