---
'@memberjunction/realtime-widget': patch
---

Fix an occasional unit test failure in the realtime widget. The loader tests no longer leave the conversations runtime loading in the background, which could fail the run on a slow CI runner after every test had passed.
