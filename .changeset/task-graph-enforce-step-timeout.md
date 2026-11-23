---
"@memberjunction/task-graph": patch
---

`TaskGraphDispatcher` now enforces a step's `policy.timeoutSeconds`. A claimed Action, Agent, Prompt, Decision or loop step that runs past its budget is abandoned and treated as a failed run (`ResultCode: 'TIMEOUT'`): the step's retry policy and `onError` apply as for any other failure, and the guarded completion write releases the claim and stops its heartbeat, so a hung executor no longer renews its lease forever. Waiting steps (Human, Wait, External) keep their own deadlines and ignore `timeoutSeconds`.
