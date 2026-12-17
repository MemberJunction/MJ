---
"@memberjunction/scheduling-actions": patch
"@memberjunction/ai-prompts": patch
---

Fix four bugs uncovered during Sage's live scheduling smoke run:

- **`Query Scheduled Jobs` serialization (`@memberjunction/scheduling-actions`)**: Query `MJ: Scheduled Jobs` with `ResultType: 'simple'` and project rows into plain JSON-serializable `ScheduledJobSummary` objects instead of passing raw `MJScheduledJobEntity` instances (which serialized as `"[MJScheduledJobEntityServer]"`).
- **`Create Scheduled Job` / `Update Scheduled Job` `JobTypeID` validation (`@memberjunction/scheduling-actions`)**: Add `BaseJobAction.resolveJobTypeId()` to validate UUIDs and resolve job type names or `DriverClass` values (such as `"Agent"` or `"Action"`) case-insensitively against `MJ: Scheduled Job Types`, returning `VALIDATION_ERROR` listing valid types before hitting SQL Server. Also validate `JobID` as a UUID in `BaseJobAction.loadJob()` and derive `ScheduledJobStatus` from `MJScheduledJobEntity['Status']`.
- **Cancelled/failed prompt & decision error reporting and `LLMDecision` parsing (`@memberjunction/ai-prompts`)**: Preserve `modelResult.errorMessage` in `AIPromptRunner.applyChatResultFields` when a model call fails or is cancelled instead of overwriting it with `"Failed to parse result into expected format; raw output saved instead"`; propagate cancellation `errorInfo` from `LLMDecision`; record `Status = 'Cancelled'` / `Cancelled = true` on caller-cancelled runs in `AIDecisionRunner.finalizeDecisionRun`; and strip `<think>`/`<reasoning>` tags and markdown code fences in `LLMDecision.parseReply`.
- **Sage default model priority (`metadata/prompts/.prompts.json`)**: Lower `Mercury 3` (`Inception Labs`) priority on `Sage - System Prompt` from `110` to `15` so unset-configuration Sage runs route to `GPT-OSS-120B` (`Cerebras`, priority `25`) and `Gemini 3.5 Flash-Lite` (`Google`, priority `20`) first.
