---
'@memberjunction/react-runtime': patch
---

Stop the `UserViewViewer` display registry test from failing on busy CI machines. It now waits for each result instead of a fixed time.
