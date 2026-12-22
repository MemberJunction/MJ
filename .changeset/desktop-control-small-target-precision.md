---
"@memberjunction/core": minor
"@memberjunction/desktop-app": minor
"@memberjunction/ng-conversations": minor
---

Add 5-part desktop control small-target precision improvements: live `SharedDisplayBounds` refresh on OS display scaling/metrics changes, native OS Accessibility Tree grounding (`Bounds`, `Enabled`, `Focused`, `Selected` + normalized `0..1000` interactive catalog), higher-resolution full-frame capture (`1600px`, JPEG `0.82`) with pixel-diff miss detection and 1:1 native zoom-crop coordinate grid fallback (plus explicit `zoom_click`), and abort-aware post-click frame-stability settle checks.
