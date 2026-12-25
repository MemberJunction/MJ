---
"@memberjunction/html-editor-core": patch
"@memberjunction/whiteboard-core": patch
"@memberjunction/artifacts-core": patch
"@memberjunction/artifacts-runtime": patch
"@memberjunction/artifacts-react": patch
"@memberjunction/markdown-core": patch
"@memberjunction/global": patch
"@memberjunction/ng-html-editor": patch
"@memberjunction/ng-whiteboard": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-livekit-room": patch
"@memberjunction/ng-conversations": patch
---

Extract pure L0/L1 UI foundations and L3 MJ runtime for MJ Docs, Sheets, Slides, HTML Editor, and Whiteboards, plus thin React wrappers and showcase integration:

- Added `@memberjunction/html-editor-core` (`L0` + `./dom` `L1` with `MJHtmlEditorController`) and re-wired `@memberjunction/ng-html-editor` onto it without breaking public APIs.
- Added `@memberjunction/whiteboard-core` (`L0` zero-RxJS state/tools/export/broker/protocol + `./dom` `L1` `MJWhiteboardController`) and re-wired `@memberjunction/ng-whiteboard`, `@memberjunction/ng-livekit-room`, and `@memberjunction/ng-conversations` cleanly onto it.
- Added `@memberjunction/artifacts-core` (`L0` Docs/Sheets/Slides/Brand Kit/Diff/Embed-slot contracts + `./dom` `L1` `MJDocViewerController`, `MJSheetViewerController`, `MJSlideDeckController`, `MJArtifactDiffController`, and `html-sandbox`) and re-wired `@memberjunction/ng-artifacts` shared utilities onto it.
- Added `@memberjunction/artifacts-runtime` (`L3` multi-provider MJ Artifact/Version/BrandKit loader, FLS-safe live embed hydrator, and zero-RxJS `MJArtifactSessionController`).
- Added `@memberjunction/artifacts-react` (`L1R` React wrappers `<MJDocViewer />`, `<MJSheetViewer />`, `<MJSlideDeckViewer />`, `<MJArtifactDiffViewer />`, `<MJHtmlEditor />`, `<MJWhiteboard />` + `./live` `L3R` `<MJLiveArtifactViewer />`) and wired the live Docs/Sheets/Slides/Whiteboard workspace into `@memberjunction/react-display-showcase`.
- Declared `mjUILayer: "L0"` on `@memberjunction/markdown-core`.
