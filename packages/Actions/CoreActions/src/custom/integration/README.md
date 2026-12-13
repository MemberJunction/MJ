# Integration & External API Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/integration/`)

Generic outbound HTTP/GraphQL/OAuth/rate-limiting primitives, Gamma AI presentation generation, and MemberJunction's dynamic connector action generator & executor (`@memberjunction/integration-engine`).

---

## Sub-Area Deep-Dive

- **[HTTP, GraphQL, OAuth, Rate Limiter & Gamma Guide](./docs/http-graphql-oauth-ratelimit.md)** — SSRF protections, authentication modes, token-bucket rate limiting, Gamma configuration, and dynamic integration CRUD dispatch.
- See also the root demo walkthrough: [`gamma-action-demo.md`](../../../gamma-action-demo.md).

---

## Action Catalog (7 actions)

| Action Name | Class Name | Key Parameters | Outputs / Result Codes | Notes |
|---|---|---|---|---|
| `HTTP Request` | `HTTPRequestAction` | `URL`, `Method`, `Headers`, `Body`, `BodyType`, `Authentication`, `Timeout`, `FollowRedirects`, `MaxRedirects`, `ResponseType` | Outputs: `ResponseStatus`, `ResponseHeaders`, `ResponseData`. Codes: `SSRF_BLOCKED`, `AUTH_CONFIG_ERROR`, `BODY_CONFIG_ERROR`, `REQUEST_FAILED` | SSRF-guarded HTTP client |
| `GraphQL Query` | `GraphQLQueryAction` | `Endpoint`, `Query`, `Variables`, `Headers`, `OperationName`, `Timeout` | `SUCCESS`, `PARTIAL_SUCCESS`, `GRAPHQL_ERROR`, `SSRF_BLOCKED`, `REQUEST_FAILED` | Executes GraphQL queries & mutations |
| `OAuth Flow` | `OAuthFlowAction` | `Operation`, `Provider`, `ClientID`, `ClientSecret`, `RedirectURI`, `Scopes`, `State`, `ResponseType`, `Code`, `RefreshToken`, `AuthorizationEndpoint`, `TokenEndpoint` | `SUCCESS`, `TOKEN_EXCHANGE_FAILED`, `TOKEN_REFRESH_FAILED`, `OAUTH_FAILED` | Generic OAuth 2.0 authorization-URL, code exchange, and refresh helper |
| `API Rate Limiter` | `APIRateLimiterAction` | `URL`, `Method`, `Headers`, `Body`, `RateLimitKey`, `MaxRequestsPerMinute`, `MaxConcurrent`, `RetryOnRateLimit`, `BackoffMs`, `MaxRetries`, `Timeout` | `SSRF_BLOCKED`, `INVALID_RATE_LIMIT`, `REQUEST_FAILED` | Backed by `APIRateLimiterManager` (`BaseSingleton`) |
| `Gamma Generate Presentation` | `GammaGeneratePresentationAction` | `InputText`, `Format`, `TextMode`, `ThemeName`, `NumCards`, `CardSplit`, `AdditionalInstructions`, `ExportAs`, `ImageSource`, `ImageModel`, `PollStatus`, `PollInterval`, `MaxPollTime` | Outputs: `GenerationId`, `GammaUrl`, `Status`, `Credits`; codes: `SUCCESS`, `GENERATION_STARTED` | Requires `gammaApiKey` / `GAMMA_API_KEY` |
| `GenerateIntegrationAction` | `GenerateIntegrationActionAction` | `IntegrationName`, `ObjectName`, `Verb` | `SUCCESS`, `INVALID_VERB`, `GENERATION_FAILED` | Mints strongly-typed integration actions on demand (e.g. `"HubSpot - Get Contact"`) |
| `IntegrationActionExecutor` | `IntegrationActionExecutor` | `IntegrationName`, `ObjectName`, `Verb`, `CompanyIntegrationID`, `ExternalID`, `IDProperty`, `Sort`, `Cursor` | `EXECUTOR_ERROR` on failure | Runtime CRUD dispatcher for generated integration actions |

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [HTTP, GraphQL, OAuth, Rate Limiter & Gamma Guide](./docs/http-graphql-oauth-ratelimit.md)
- [Gamma Action Demo](../../../gamma-action-demo.md)
