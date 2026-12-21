---
"@memberjunction/ng-actions": patch
---

Fix the Action Test Harness Formatted View showing `null` for every output parameter (#7872). `GetOutputParamValue` now parses `ResultData` when it arrives as RunAction's JSON string and finds the parameter by name in the list of params RunAction sends (an array or an index-keyed object), in that list under `Params` for a chat-receipt result, or in a name-keyed object. Raw JSON, Copy and the `ExecutionComplete` event still carry `ResultData` as received.
