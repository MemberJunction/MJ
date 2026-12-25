---
"@memberjunction/html-editor-core": patch
"@memberjunction/whiteboard-core": patch
"@memberjunction/artifacts-core": patch
"@memberjunction/markdown-core": patch
"@memberjunction/ng-html-editor": patch
"@memberjunction/ng-whiteboard": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-livekit-room": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/standards": patch
"@memberjunction/global": patch
---

Wave 0 true lift-and-shift salvage (superseding closed #8277): extract framework-agnostic `@memberjunction/html-editor-core` (L0 + `./dom` engine), `@memberjunction/whiteboard-core` (L0 state/tools/export/widget core), and `@memberjunction/artifacts-core` (`line-diff` L0 + `html-sandbox` `./dom` L1) with full Angular consumer delegation and deletion of duplicated Angular code/tests, declare `"mjUILayer": "L0"` on `@memberjunction/markdown-core`, and codify + enforce the True Lift-and-Shift / Zero Parallel Clone consumer-adoption rule in `ui-layers` (`@memberjunction/standards`) and UI layering documentation.
