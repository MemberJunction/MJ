---
"@memberjunction/ng-base-forms": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-conversations": patch
---

Fix three live-testing UX issues in unified Docs/Sheets/Slides commenting and Library document import:

- Prevent raw `@{"type":"agent",...}` wire mention JSON from flashing in the Docs comment composer while posting (and add defense-in-depth normalization in `CommentComposerComponent.DraftText`).
- Rename Docs right-click context menu items from "Add Anchored Comment" to "Add Comment" and auto-focus the comment composer textarea across Docs, Sheets, and Slides when adding a comment.
- Transition immediately to the full-canvas Artifact Viewer after creating, importing, or synthesizing a Library document (reloading workspace data in the background) and show explicit "Importing…" progress inside the upload/import dialog.
