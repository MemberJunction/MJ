---
"@memberjunction/core": minor
"@memberjunction/diagram-core": minor
"@memberjunction/html-editor-core": minor
"@memberjunction/mobile-app": minor
---

Fix three launch-readiness issues:

- **`@memberjunction/html-editor-core`**: Coalesce `DOMPurify.sanitize(..., { RETURN_DOM_FRAGMENT: true })` to an empty `DocumentFragment` so compilation succeeds cleanly on both DOMPurify 3.3 and 3.5+ (`DocumentFragment | null` return type).
- **`@memberjunction/mobile-app`**: Keep `query/view-type-required-fields.util.js` in `@memberjunction/viewing-core`'s Metro bundle-diet keep-list, trim unused desktop `@memberjunction/display-core` barrel modules to empty ESM, and stub server/desktop-only `@memberjunction/core-entities` `engines/projects.js` so `bundle-diet.test.ts` and Hermes bundle exports stay green and within budget.
- **`@memberjunction/diagram-core`**: Guard `new Intl.Segmenter('en', { granularity: 'grapheme' })` behind a runtime capability check with an `Array.from(text)` fallback in `segmentGraphemes()` so React Native Hermes never throws on module load.
- **Metadata (`Inbox: Draft Reply`)**: Switch `SelectionStrategy` from `"Specific"` (with 0 prompt model rows) to `"ByPower"` with `PowerPreference: "Balanced"`, matching `Inbox: Categorize & Prioritize Message`.
