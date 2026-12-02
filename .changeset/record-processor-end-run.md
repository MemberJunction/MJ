---
"@memberjunction/record-set-processor-base": patch
"@memberjunction/record-set-processor": patch
---

Record processors can declare an optional `EndRun` hook that the run awaits after building its summary and before completing the run, on every run that began, whatever its outcome; a failing hook is logged and leaves the run's outcome unchanged. `WriteBackProcessor` forwards it to the processor it wraps.
