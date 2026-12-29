---
"@memberjunction/sql-parser": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/codegen-lib": patch
---

A parameter a query passes straight to a composed query (`{{query:"Path/Child(X=X)"}}`) is now required only when the composed query's parameter is required. Before, the pass-through alone made it required, so a query that only forwarded an optional filter refused every run without it ("Required parameter 'X' is missing"), and every query composing it had to pass the value too (`MJQ_COMPOSITION_MISSING_ARGUMENT`).

- `TemplateParameter.IsRequired` no longer counts a pass-through argument; the new `ForwardedTo` lists the composed parameters such an argument feeds, and `ParameterUse.ForwardedTo` marks the use. A `default(…)` wrapping a whole composition argument (`Child(X=X | default('ARP'))`) now makes it optional, like a `default` in a hole. An argument expression that reads the parameter (`Lo=Floor + 4`) still makes it required.
- Query extraction sets a pass-through parameter's stored `IsRequired` from the composed query's stored parameter row (a server-set row never requires it). A chain resolves one level at a time; `mj query refresh` re-extracts queries dependencies first, so rows written before this change are corrected by a refresh. A composed query that cannot be read leaves the parameter optional, with a note in `ExtractionMessage`. `Manual` rows keep their flag as before.
- Typed query CodeGen takes a pass-through parameter's optionality from its stored row instead of the template.
