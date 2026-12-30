---
"@memberjunction/communication-types": patch
"@memberjunction/communication-engine": patch
---

Fix Communication Engine batch-send error semantics (#2819): prevent `StartLog` and post-send log save failures from blocking dispatch or turning accepted sends into thrown errors (recording them on `MessageResult.AuditError`), convert template-processing and per-recipient errors into `Success: false` batch results so remaining recipients still send, ensure `SendMessages` always finalizes the run in `finally` without discarding results when `EndRun` fails, and allow `CommunicationEngineBase.EndRun` to mark failed runs with `Status = 'Failed'` and `ErrorMessage`.
