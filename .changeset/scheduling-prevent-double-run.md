---
"@memberjunction/core": minor
"@memberjunction/scheduling-engine": minor
---

Prevent scheduled jobs from running twice for the same occurrence by advancing `NextRunAt` past early-dispatched slots, coalescing overlapping poll timer callbacks, re-arming the poll timer on run completion, and adding an optional `DueBefore` guard to `spAcquireScheduledJobLock`.
