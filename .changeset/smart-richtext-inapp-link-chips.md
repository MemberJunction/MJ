---
"@memberjunction/global": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/entity-forms-core": patch
"@memberjunction/inline-links-core": patch
"@memberjunction/ng-base-forms": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
---

Shared in-app link token parser + smart multi-line record/app chips.

- `@memberjunction/global` now owns the single, UI-agnostic in-app link grammar (`ParseInAppLinkTokens`): the exact Chat syntaxes (`@{"_mode":"mention","type":"record"|"app"|...}` JSON tokens, `[[Entity|ID|Label]]`, `[[app:...]]`) with exact `SourceStart/End` + `RenderedStart/End` offsets, rendered text, source⇄rendered cursor mapping, atomic insert/replace/delete helpers (surrogate-safe), canonical serializers, and scheme/control-char safety checks. The markdown code-range, wiki-citation and app-nav scanners moved here from `ai-core-plus`.
- `@memberjunction/ai-core-plus` delegates to the shared parser (`CreateRecordLink`, `RecordLinkKeyMap`, citations, app-nav); the moved functions remain as `@deprecated` stubs. A parity suite guards Chat ⇔ shared parser equivalence.
- UI push-down of the framework-agnostic pieces: `@memberjunction/entity-forms-core` (L2) gains the MJ-metadata-aware chip model + FLS-safe picker search; the new `@memberjunction/inline-links-core` (L1, depends only on `@memberjunction/global`) holds the contenteditable chip-editor DOM helpers (hydrate / byte-exact serialize / caret ⇄ source offsets / canonical-DOM check).
- `@memberjunction/ng-base-forms` adds shared `<mj-inline-link-chip>`, `<mj-inline-link-text>` (read mode), `<mj-inline-link-editor>` (atomic chip editor, `@` / "+ Link Record / App" picker, Backspace/× removal, Ctrl/⌘+click open, raw-token copy/paste) and `<mj-inline-link-picker>`. `mj-form-field` renders tokens in multi-line fields as chips (`InlineLinks` input: `auto` | `always` | `off`) and emits router-free `record` / new `app` `Navigate` events (`FormContext.enableAppLinks` lets hosts that only route records keep app chips inert). The comment parser reuses the shared brace matcher.
- `@memberjunction/ng-conversations` message rendering imports the scanners from `@memberjunction/global`.
- `@memberjunction/ng-explorer-core` routes the new `app` form navigation kind through `NavigationService.OpenAppFromChat`.
