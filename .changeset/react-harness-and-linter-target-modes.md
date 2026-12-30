---
"@memberjunction/react-linter": patch
"@memberjunction/react-test-harness": patch
---

Add a `Target: 'legacy' | 'displays'` contract mode to `@memberjunction/react-linter` and `@memberjunction/react-test-harness` (default `'displays'`):

- **`@memberjunction/react-linter`**: Export `ComponentTarget` and `LEGACY_SKIPPED_RULES`, add `LinterOptions.Target`, and add the `legacy-target-contract` rule. Under `Target: 'legacy'`, reject `language: 'tsx'` / `'ts'` (root and dependencies), inline TypeScript syntax, and any read of `displays`, `primitives`, `utilities.views`, or `utilities.queries` with actionable messages naming the cause; restrict `utilities.ai` to the 6.2 API surface (`ExecutePrompt`, `EmbedText`); and skip post-6.2 rules (`no-unsafe-eval-or-dom`) to preserve 6.2 lint parity. Under `Target: 'displays'`, allow `primitives`, `displays`, `utilities.views`, `utilities.queries`, `utilities.ops`, and `utilities.ai.Decide`.
- **`@memberjunction/react-test-harness`**: Add `Target` to `BrowserContextOptions`, `TestHarnessOptions`, `ComponentExecutionOptions`, and the CLI (`--target <legacy|displays>`). Under `Target: 'legacy'`, keep the exact 6.2 runtime contract (React 18.2, 6.2 root props/utilities/callbacks without `primitives`, `displays`, `views`, `queries`, or `OpenUserView`, raw ISO string dates from `RunView`, and default `networkAccess: 'unrestricted'`). Under `Target: 'displays'`, inject React 19, all 17 host UI primitives, all 18 display components (`DataGrid` through `QueryViewer`), and `utilities.views` / `utilities.queries` from locally bundled runtime assets with zero external runtime CDN requests.
