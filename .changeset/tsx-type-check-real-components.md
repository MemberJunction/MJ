---
"@memberjunction/react-linter": patch
---

TSX type check (Gate G8) now passes ordinary component code:

- Each `spec.libraries[].globalVariable` is declared as an ambient global — with real typings when the caller passes `libraryDeclarations`, otherwise with a deliberately loose type and a warning that checking stops at that library.
- JSX, intrinsic elements, events, refs and hooks come from `@types/react` (parsed once and cached) instead of a hand-written shim, and `tsxMetadata.jsxTransform: 'react-jsx'` resolves `react/jsx-runtime`.
- Severity is tiered: errors inside the generated contract or an injected source are `medium` `tsx-contract-defect` findings, a field that exists on the entity but is not declared on the spec is `medium`, and so is an unguarded `utilities.ai` / `utilities.search`.
- New extension points on `TsxTypeCheckOptions` (and `LinterOptions.tsxTypeCheck`): `libraryDeclarations`, `ambientSources`, `diagnosticFilter`, `severityOverride`. `componentRole` `form`, `form-panel` and `widget` add their host props to the generated `Props`.
- `TsxTypeCheckResult.warnings` surfaces generator warnings; `utilities.md.GetEntityObject` and `utilities.ai.Decide` are declared; RunView `Fields` narrows `Results`; `RunViews` is typed per entry; the `codeLanguage` alias resolves through the runtime's resolver everywhere.
