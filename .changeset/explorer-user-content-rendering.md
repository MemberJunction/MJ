---
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-code-editor": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/core": patch
---

Explorer shows user-supplied values as data. The entity data grid uses only plain CSS colours from a saved view's column styles and escapes every value it writes into an HTML attribute; a URL cell links with `http:` or `https:` only. `HighlightUtil.EscapeHtml` escapes `&`, `<`, `>`, `"` and `'` in every environment, and entity cards use it for their text. The composition token tooltip in the code editor shows the query category as text. `CoerceImageSrc` reads a value's scheme the way a browser does and returns the cleaned value. The Component artifact viewer asks before it runs a component from a version that a different user wrote, and names that user; `IsArtifactVersionWrittenByUser` and `ArtifactVersionAuthorName` are exported from `@memberjunction/ng-artifacts`. The realtime interactive component channel loads only Component artifact versions that the signed-in user wrote.
