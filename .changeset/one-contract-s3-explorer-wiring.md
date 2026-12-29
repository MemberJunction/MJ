---
"@memberjunction/ng-explorer-app": patch
"@memberjunction/ng-react": patch
---

Wire @memberjunction/ui-primitives-core tokens.css and primitives.css into @memberjunction/ng-explorer-app styles.scss under the Explorer @layer cascade, and add deterministic Vitest verification for omitted codeLanguage->jsx defaulting, props.primitives isolation, utilities.ops allowlist enforcement, and TSX/JSX coexistence in @memberjunction/ng-react.
