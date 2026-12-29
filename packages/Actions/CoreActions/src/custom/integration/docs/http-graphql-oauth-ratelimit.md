# HTTP, GraphQL, OAuth, Rate Limiter & Integration Connectors

> [Core Actions Root](../../../../README.md) / [Integration](../README.md) / **HTTP, GraphQL, OAuth & Rate Limiting**

Operational details, security controls, and configuration for the integration primitives in `src/custom/integration/`.

---

## 1. SSRF Protection on Outbound Requests

`HTTP Request`, `GraphQL Query`, and `API Rate Limiter` validate target URLs against `@memberjunction/network-utils` before connecting, blocking loopback, private RFC-1918, link-local, and cloud metadata endpoints (`ResultCode: 'SSRF_BLOCKED'`).

## 2. `API Rate Limiter` (`APIRateLimiterManager`)

`APIRateLimiterManager` is a `BaseSingleton` holding per-`RateLimitKey` `APIRateLimiter` instances that coordinate both requests-per-minute (`MaxRequestsPerMinute`) and concurrency (`MaxConcurrent`) across concurrent action calls, with optional exponential backoff retries on HTTP `429` (`RetryOnRateLimit`, `BackoffMs`, `MaxRetries`).

## 3. `Gamma Generate Presentation`

Calls Gamma's Generations API (`POST` + polling `GET /v0.2/generations/{id}`):
- **Configuration:** Set `gammaApiKey` (`sk-gamma-...`) in `mj.config.cjs` or `GAMMA_API_KEY` in the environment (requires a Gamma Pro+ account).
- **Polling:** Set `PollStatus: true` (default) to wait until `completed` and receive `GammaUrl` + `Credits`, or `PollStatus: false` to return immediately with `GENERATION_STARTED` and `GenerationId`.
- See [`gamma-action-demo.md`](../../../../gamma-action-demo.md) for a full walkthrough.

## 4. Dynamic Integration Actions (`GenerateIntegrationAction` & `IntegrationActionExecutor`)

- **`GenerateIntegrationAction`** mints metadata-backed CRUD actions for any configured MemberJunction Integration + external object + verb (for example, `"HubSpot - Get Contact"` or `"Salesforce - Search Deals"`), setting their `DriverClass` to `IntegrationActionExecutor`.
- **`IntegrationActionExecutor`** resolves the `CompanyIntegrationID` and dispatches the typed CRUD verb (`Get`, `List`/`Search`, `Create`, `Update`, `Delete`) through `@memberjunction/integration-engine`.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const gql = await ActionEngineServer.Instance.RunAction({
    ActionName: 'GraphQL Query',
    Params: [
        { Name: 'Endpoint', Value: 'https://api.example.com/graphql' },
        { Name: 'Query', Value: 'query GetStatus { health { ok version } }' },
        { Name: 'Timeout', Value: 10000 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Integration README](../README.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
