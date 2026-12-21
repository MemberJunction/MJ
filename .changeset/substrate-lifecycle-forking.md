---
'@memberjunction/ai-agent-harness': patch
---

Ensure `Finalize(handle, 'awaiting_feedback')` suspends Substrate actors synchronously (`DURABILITY_MODE_SYNCHRONOUS`) before calling `CreateTag`, add end-to-end `HttpSubstrateControlClient` test coverage for `ForkFromTag` `sourceTag` `ObjectRef` serialization, and document the Day-1 portable disk/workspace + browser-profile persistence baseline.
