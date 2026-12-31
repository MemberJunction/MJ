---
"@memberjunction/ai-cli": patch
"@memberjunction/cli": patch
---

`mj ai agents run --timeout` is now enforced; it was accepted and ignored. When it elapses the run is cancelled, and the command exits with an error that names the run. The documented default is five minutes, so pass a larger `--timeout` for an agent that takes longer.
