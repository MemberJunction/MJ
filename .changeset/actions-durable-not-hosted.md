---
"@memberjunction/actions": patch
---

A Durable `After*` binding that a process can neither queue (no durable submitter, such as a CLI or check harness) nor run (the action's class is not registered there) now returns `NOT_HOSTED` instead of scheduling a run that could only fail. The result is written to the action execution log like any other failed run, and reported once per binding per process. A process with a submitter still queues it. `ActionEngineServer.IsActionHostedHere` answers whether this process registers the action's class.
