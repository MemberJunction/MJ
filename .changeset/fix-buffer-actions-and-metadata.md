---
"@memberjunction/core": minor
"@memberjunction/actions-bizapps-social": minor
---

Fix Buffer GraphQL v2 action contract, rate-limit retry handling, error formatting, and action metadata parity:

- **F1 (`schedulingType`):** Send `schedulingType` (`'automatic'` default, configurable via `SchedulingType` input) on `createPost` mutations and validate invalid values before `HttpPost`. *(No live failure was observed for F1; this is a defensive alignment with Buffer's GraphQL `CreatePostInput` schema.)*
- **F2 (Bounded, abortable HTTP 429 retries):** Replace recursive 429 retries in `BufferBaseAction.executeGraphQL` with a bounded iterative loop (`MAX_RATE_LIMIT_RETRIES = 3`) honoring `RunActionParams.AbortSignal` (returning `TIMEOUT` immediately on abort/timeout instead of waking and double-posting), throwing `BufferGraphQLError` (`RATE_LIMIT`) on exhaustion, and preserving `RATE_LIMIT` / `TIMEOUT` result codes in `BufferCreatePostAction`.
- **F7 (Safe HTTP error details):** Add `formatBufferError` to surface `HttpError.Data` messages (truncated to 500 chars, never serializing headers or auth tokens).
- **Metadata parity (`metadata/actions/.biz-apps-social.json`):** Switch `bufferCommonParams` from `commonSocialParams` to `oauthParams` (removing obsolete v1 `ProfileID`), update `Get Profiles (Buffer)` `DriverClass` to `BufferGetChannelsAction`, keep `CompanyIntegrationID` `IsRequired: true`, align all active `MJ: Action Params` (`Simple Object` for object params/outputs) and `MJ: Action Result Codes` across all 8 Buffer actions, delete the 42 obsolete v1 `MJ: Action Params` via `deleteRecord`, and update Buffer docs and parity tests.
  - **Upgrade note for hosts with existing Buffer parameter bindings:** Deleting the 42 obsolete Buffer `MJ: Action Params` will fail on a foreign-key constraint if a host has `EntityActionParam` or `ScheduledActionParam` rows pointing at any of those 42 `ActionParam` IDs (see `packages/MetadataSync/README.md:927-951` and the prior 102 HubSpot parameter deletes in `migrations/v5/V202603192021__v5.14.x__Metadata_Sync.sql`). Before running the release metadata sync, locate any bound rows with:
    `SELECT eap.ID, eap.EntityActionID, ap.Name FROM __mj.EntityActionParam eap JOIN __mj.ActionParam ap ON ap.ID = eap.ActionParamID JOIN __mj.Action a ON a.ID = ap.ActionID WHERE a.Name LIKE '%(Buffer)%'` and the equivalent query against `__mj.ScheduledActionParam`, and remove or remap them first.
