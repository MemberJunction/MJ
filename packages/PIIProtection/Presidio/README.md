# @memberjunction/pii-presidio

Use an approved private [Presidio Analyzer](https://microsoft.github.io/presidio/analyzer/) for Stage 2 span extraction. The analyzer receives the original text, allowlist and context words. Keep it inside the permitted data boundary. The [local Compose example](../../../docker/presidio/README.md) binds only to loopback.

```ts
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import { PresidioAnalyzerPIIDetector } from '@memberjunction/pii-presidio';

const model = new PresidioAnalyzerPIIDetector({ TimeoutMs: 5000, MaxConcurrency: 4 });
if (!(await model.HealthCheck())) throw new Error('Analyzer unavailable');

const engine = new PIIProtectionEngine({ Stage2Model: model, Stage2TimeoutMs: 5000 });
const result = await engine.Redact('Call Ada Lovelace', {
    EntityTypes: ['PERSON'],
    EnableStage2: 'Always',
    Stage2FailureMode: 'FailClosed',
});
```

`BaseUrl` defaults to `MJ_PRESIDIO_ANALYZER_URL`, then `http://127.0.0.1:5002`. Loopback defaults to `TrustTier: 'Local'`. Other hosts default to `VPC_Private`. Set the tier to match the deployment. Use HTTPS for network traffic and configure `Authorization`, `ApiKey` (sent as `X-API-Key`) or `Headers` for a gateway. Redirects are refused. `Language` defaults to English (`en`). `FetchImpl` supports an injected transport.

Each nonempty input uses one POST to `/analyze`, up to four concurrent requests per batch. The shorter of the configured five-second timeout and the engine's per-call timeout applies. `HealthCheck` uses GET `/health`. Responses are filtered to requested entities, translated from Python code points to UTF-16, and returned without raw values. Use `CUSTOM:NRP`, `CUSTOM:MEDICAL_LICENSE` or `CUSTOM:<wire label>` for custom recognizers. `US_BANK_NUMBER` maps to `FINANCIAL_ACCOUNT` and `MEDICAL_DISEASE_DISORDER` maps to `MEDICAL_CONDITION`.

The driver's default `FailureMode: 'FailClosed'` throws a sanitized error. The engine separately applies its own policy. Keep both fail-closed when extraction is required. Explicit driver `FallbackToStage1` returns no spans for each failed input, so the engine cannot mark those failures as degraded. Prefer engine-level fallback for degradation reporting. Caller cancellation always rejects.

This detector only extracts spans. A core policy that also requires candidate verification can fail or fall back on mixed input. Use a verification-capable model for that policy. Confirm the analyzer actually supports every required label through `/supportedentities?language=en` before relying on a profile.
