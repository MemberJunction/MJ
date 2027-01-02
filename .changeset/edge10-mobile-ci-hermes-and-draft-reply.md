---
"@memberjunction/ai-agents": minor
"@memberjunction/core": minor
"@memberjunction/diagram-core": minor
"@memberjunction/html-editor-core": minor
"@memberjunction/mobile-app": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-inbox-workspace": minor
---

Fix launch-readiness and pre-existing `next` test/typecheck/metadata-drift issues:

- **`@memberjunction/html-editor-core`**: Coalesce `DOMPurify.sanitize(..., { RETURN_DOM_FRAGMENT: true })` to an empty `DocumentFragment` so compilation succeeds cleanly on both DOMPurify 3.3 and 3.5+ (`DocumentFragment | null` return type).
- **`@memberjunction/mobile-app`**: Keep `query/view-type-required-fields.util.js` in `@memberjunction/viewing-core`'s Metro bundle-diet keep-list, trim unused desktop `@memberjunction/display-core` barrel modules to empty ESM, and stub server/desktop-only `@memberjunction/core-entities` `engines/projects.js` so `bundle-diet.test.ts` and Hermes bundle exports stay green and within budget.
- **`@memberjunction/diagram-core`**: Guard `new Intl.Segmenter('en', { granularity: 'grapheme' })` behind a runtime capability check with an `Array.from(text)` fallback in `segmentGraphemes()` so React Native Hermes never throws on module load.
- **Metadata (`Inbox: Draft Reply` & Cross-App Projects)**: Switch `SelectionStrategy` from `"Specific"` (with 0 prompt model rows) to `"ByPower"` with `PowerPreference: "Balanced"`, matching `Inbox: Categorize & Prioritize Message`; uppercase all lowercase `"ID"` primary-key UUIDs in Cross-App Projects metadata JSON files to match SQL Server uppercase UUID formatting.
- **`@memberjunction/ng-inbox-workspace` / `@memberjunction/ng-dashboards` / `@memberjunction/ai-agents` / `@memberjunction/ng-explorer-core` tests**: Fix `InboxEngine.Invalidate(provider)` and `ParsedInboxFeedResult` test type mismatches in `test:types`, initialize `PolicyProjectRows` in the Chief of Staff governance policy test harness, add `ProjectScopeMode: 'All'` to the default posture assertion in `autonomous-policy-defaults.spec.ts`, and update the Projects empty-state contrast regex in `library-sharing-and-deeplinks.spec.ts`.
