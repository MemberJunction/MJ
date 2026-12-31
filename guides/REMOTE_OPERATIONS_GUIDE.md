# Remote Operations Guide

**Remote Operations are MemberJunction's 4th data primitive** — a *typed, provider-routed server capability
that the browser and server both invoke through one call site*. They complete the set you already use every
day:

| # | Primitive | Shape | What it's for |
|---|---|---|---|
| 1 | `BaseEntity` | record CRUD | save / load / delete a single row, with validation + Record Changes |
| 2 | `RunView` | **dynamic** set reads | filter / sort / page over an entity at runtime |
| 3 | `RunQuery` | **stored, parameterized** queries | run a named, pre-defined query (often cross-entity / hand-tuned SQL) by key |
| 4 | **`BaseRemotableOperation`** | **typed RPC** | "run X on the server" — typed structured **input → output** that isn't a read or a CRUD write |

All four share one shape: **one call site that works on client and server, with the provider routing** —
`entity.Save()`, `rv.RunView()`, `rq.RunQuery()`, and now `op.Execute()`. On the client each marshals over
GraphQL; on the server each runs in-process. You write the same code regardless of tier.

So the mental slot for a Remote Operation is: *"I have a server capability that's neither a row write
(`BaseEntity`), a dynamic query (`RunView`), nor a stored query (`RunQuery`) — it takes typed input and returns
typed output."* Running a record process, rendering a template, kicking off clustering, classifying text.

> **Read this before hand-writing a TypeGraphQL resolver + a typed GraphQL client + duplicated I/O types for a
> non-CRUD capability.** That ceremony is exactly what Remote Operations replaces.
>
> 📊 **New to the idea?** Start with the **[Remote Operations Showcase](../packages/MJCore/docs/REMOTE_OPERATIONS_SHOWCASE.md)** — a
> visual before/after (with diagrams) of the layers this removes, built from two real migrations in this PR.

## When to use what

| Need | Tool |
|---|---|
| Table-backed record **CRUD** | **`BaseEntity`** (already generated) |
| A **dynamic** filtered/sorted read over an entity | **`RunView`** |
| A **stored, parameterized** query by key | **`RunQuery`** |
| A typed capability the **browser and server both invoke**, one type system | **`BaseRemotableOperation`** (this guide) |
| A metadata/string-discoverable boundary for **agents / workflows / low-code** | **Action** |
| A first-class **public GraphQL API** surface, or an unusual transport (upload, native stream) | **bespoke typed resolver** |

Remote Operations is **not** a replacement for Actions. Actions are the *agent surface* (their I/O is an
untyped `ActionParam` bag, by design); Remote Operations add **compile-time typed structured I/O declared once
and shared by both sides**, a structured-object input model, and a code-oriented registry distinct from the
agent catalog.

## Three ways to author an operation

Every operation is a subclass of `BaseRemotableOperation<TInput, TOutput>` registered under a stable key. The
**typed base** (key, execution mode, scope, and the `TInput`/`TOutput` interfaces) can be hand-written or, now,
**CodeGen-emitted from an `MJ: Remote Operations` metadata row** — the typed peer of generated entity
subclasses. How much you write depends on the row's `GenerationType`:

| `GenerationType` | CodeGen emits | You write |
|---|---|---|
| **`Manual`** | a typed **base shell** (no body, no `@RegisterClass`) | a hand-authored **server subclass** with `InternalExecute` + `@RegisterClass` |
| **`AI`** | a **complete registered class** with an LLM-authored body (after approval) | nothing — describe it in `Description` and approve the code |
| **`Default`** | a complete registered class with default/boilerplate plumbing | nothing |

The generated bases land in `@memberjunction/core-entities` (`generated/remote_operations.ts`) for the MJ repo,
or a downstream repo's `GeneratedEntities` — parallel to the entity-subclass split (`CoreRemoteOperations` /
`RemoteOperations` CodeGen output config). The emitter de-dups shared type definitions and emits each operation's
declared library imports + the always-available defaults.

### 1 — Manual (hand-authored subclass)

Add an `MJ: Remote Operations` row with `GenerationType='Manual'` and the typed I/O definitions; CodeGen emits
the base, and you supply the body in a server subclass that extends it:

```typescript
import { RegisterClass } from '@memberjunction/global';
import { BaseRemotableOperation, IMetadataProvider, UserInfo } from '@memberjunction/core';
// CodeGen-emitted base (OperationKey / ExecutionMode / RequiredScope / typed I/O all come from metadata):
import { RecordProcessGetRunStatusOperation, type RecordProcessGetRunStatusInput, type RecordProcessGetRunStatusOutput } from '@memberjunction/core-entities';

@RegisterClass(BaseRemotableOperation, 'RecordProcess.GetRunStatus')
export class RecordProcessGetRunStatusServerOperation extends RecordProcessGetRunStatusOperation {
    // Use `provider`/`user` for data access (never `new Metadata()`); the typed signature comes from the base.
    protected async InternalExecute(input: RecordProcessGetRunStatusInput, provider: IMetadataProvider, user: UserInfo): Promise<RecordProcessGetRunStatusOutput> {
        const run = await provider.GetEntityObject('MJ: Process Runs', user);
        await run.Load(input.processRunID);
        return { status: run.Status, processed: run.ProcessedItems, total: run.TotalItemCount, success: run.SuccessCount, error: run.ErrorCount, skipped: run.SkippedCount };
    }
}
```

The server subclass registers **last** (it imports + extends the generated base), so it wins ClassFactory
dispatch by key.

### 2 — AI-from-Description (RO-4)

Set `GenerationType='AI'` and a clear `Description`; **no hand-written subclass at all**. On save,
`MJRemoteOperationEntityServer` calls the **`Generate Remote Operation Code`** prompt to author the body of
`InternalExecute`, stores it in `Code`, records the libraries it used in `LibrariesObject`, and sets
`CodeApprovalStatus='Pending'`. After a human approves, CodeGen emits a complete `@RegisterClass`'d class with
that body. Changing the `Description` re-generates and re-resets approval (unless `CodeLocked`).

**The ambient contract the model codes against** — taught by the generation prompt:

- `input: TInput` — the typed payload
- `provider: IMetadataProvider` — `RunView.FromMetadataProvider(provider)`, `provider.GetEntityObject(name, user)`
- `user: UserInfo` — the acting user (threaded into every data call)
- `context: RemoteOpServerContext` — `context.emitProgress(...)` for `LongRunning`
- the **default libraries** (`RunView`, `Metadata`, `RunQuery` from `@memberjunction/core`), imported for every body

Anything beyond the defaults is **declared** by the model and stored in the `Libraries` JSONType field
(`Array<RemoteOperationLibrary>` of `{ Library, ItemsUsed[] }`); the emitter turns each entry into an `import`.
Most ops — "RunView some rows, shape them, return" — declare **zero** libraries.

### 3 — Default plumbing

`GenerationType='Default'` emits a complete class with boilerplate plumbing (no LLM). Useful for rote shapes;
the smallest deployment footprint.

## Calling an operation

The same call site works on the client and the server:

```typescript
const result = await new TemplateRunOperation().Execute({ templateID, data });
if (result.Success) {
    console.log(result.Output?.output);   // typed TOutput
}
```

- **Client**: `Execute` routes through `GraphQLDataProvider`, which marshals the call over the generic
  `ExecuteRemoteOperation` mutation and parses the typed result back.
- **Server**: `Execute` routes through `DatabaseProviderBase`, which resolves the operation by key from the
  ClassFactory and runs it **in-process** via `ExecuteServer`.

Both never throw for logical failures — inspect `result.Success` / `result.ResultCode` / `result.ErrorMessage`.
**Server-side callers must pass the acting user** in the options (`Execute(input, { provider, user })`); the
browser session supplies it automatically.

### The `RouteOperation` power tool

`IRemoteOperationProvider.RouteOperation(key, input, options)` (implemented once in `ProviderBase`) is the
public, stringly-typed transport seam. **Prefer the typed `Operation.Execute()`** — `RouteOperation` is for
dynamic dispatch / generic tooling, not for building significant systems. Only **registered** operations are
routable, and every call is authorized server-side, so it is safe by construction.

## Authorization

The server resolver (`ExecuteRemoteOperationResolver`) composes the **existing** auth seams — an operation never
*requires* an API key:

1. **Resolve the acting user** (`GetUserFromPayload`) — works for interactive OAuth/JWT and API-key sessions.
2. **API-key scope gate** (`CheckAPIKeyScopeAuthorization(RequiredScope, key, userPayload)`) — a **no-op for
   interactive users**, enforced for API-key / MCP callers; `RequiredScope` is optional and seeded as an
   `MJ: API Scopes` row (e.g. `recordprocess:execute`).
3. **Metadata gate** (`RemoteOperationEngineBase.IsInvokable`) — defense-in-depth: the operation's row must be
   `Active`, and `AI` ops must additionally be `Approved`, so a registered-but-disabled (or unapproved AI)
   operation is rejected on the wire even though its class is still in code. A code-only op with no row passes.
4. **System-user gate** (`RequiresSystemUser`) and the entity-permission ceiling, as the operation touches data.
5. **Scope-limited gate** (`AllowScopeLimitedPrincipals`) — anonymous magic-link guests and resource-scoped
   magic-link sessions are refused unless the operation sets `AllowScopeLimitedPrincipals = true`.
6. The operation's own **`Authorize(input, user)`** hook.

So a logged-in user is bounded by their role/entity permissions; an API-key caller additionally clears the scope.

### Serving magic-link guests

A magic-link session's scope is enforced by row-level security on entity reads. It does not bound what an
operation does — an operation runs server code, often with more reach than the caller's own reads. So an
operation serves a scope-limited session only when it opts in, and an operation that opts in **must** check
the scope itself in `Authorize`:

```typescript
@RegisterClass(BaseRemotableOperation, 'Forms.SaveResponse')
export class SaveResponseServerOperation extends FormsSaveResponseOperation {
    public override readonly AllowScopeLimitedPrincipals = true;

    protected override async Authorize(input: FormsSaveResponseInput, user: UserInfo): Promise<boolean> {
        const scopeId = user.MagicLinkScope?.ResourceID;
        if (scopeId) {
            return UUIDsEqual(scopeId, input.DistributionID); // a scoped guest acts only on its own resource
        }
        return !user.IsMagicLinkAnonymous; // an anonymous guest with no resource has nothing to act on
    }
}
```

## Long-running operations (RO-3)

Set `ExecutionMode = 'LongRunning'` for operations backed by a tracked run (e.g. a `ProcessRun`); the handle is
the run ID, and the body reports progress through the execution context:

```typescript
// inside InternalExecute(input, provider, user, context):
context.emitProgress({ OperationKey: this.OperationKey, Processed: n, Total: t, Status: 'Running', Message: `…` });
```

**Attached, both tiers (shipped).** Operations *emit* typed `RemoteOpProgress`, and an **attached** caller's
`onProgress` receives it:

- **In-process** — immediate (`emitProgress → onProgress`). `RecordProcess.RunNow` forwards the
  `RecordSetProcessor`'s per-batch progress this way.
- **Over the wire** — the client (`GraphQLDataProvider`) opens a `RemoteOperationProgress` GraphQL subscription
  with a self-generated `channelId`, passes that id to the `ExecuteRemoteOperation` mutation, and the server
  publishes each emitted `RemoteOpProgress` to that channel (`@Subscription`/`@PubSub` in
  `ExecuteRemoteOperationResolver`). Filtered by `channelId` so concurrent calls never interleave; progress is
  best-effort (a channel error never fails the call); the subscription is torn down when the call ends. A
  browser caller's `onProgress` fires live during a `LongRunning` mutation — no API change, just pass `onProgress`.

**Detached mode (partial).** Today `mode: 'detached'` still completes synchronously and returns the run handle
(`ProcessRunID`), which the caller can poll via `RecordProcess.GetRunStatus` — correct, but not yet
*fire-and-forget*. True return-immediately background execution + completion notification is the remaining
piece; it needs a durable execution context (so the run outlives the request) and a completion-notification
mechanism — the latter is an open design decision (reuse the push/notification entity vs. a new one) called
out in `plans/record-set-processing-and-record-processes.md` §17. Deliberately not rushed.

## Governance, Policy Intersection & Operator Overrides

Every `MJ: Remote Operations` record carries explicit governance columns alongside sync-exempt operator override columns:

| Column | Purpose | Default |
|---|---|---|
| `ExposureTier` | Publication boundary: `Internal`, `AuthenticatedExternal`, or `PublicAnonymous` | `Internal` |
| `ApplicationID` | Optional FK to `MJ: Applications` for application-scoped governance | `NULL` |
| `AuthorizationID` | Optional FK to `MJ: Authorizations` evaluated centrally via `AuthorizationEvaluator` | `NULL` |
| `AllowedPrincipalClasses` | Optional comma-delimited allowlist (`UserJWT,APIKey,MagicLink,PublicAnonymous,System`) | `NULL` (tier default) |
| `SideEffectClass` | Coarse mutation classification (`Read`, `Write`, `Admin`) | `Write` |
| `MaxCallsPerMinute` | Per-principal sliding-window rate limit enforced by the central dispatcher | `NULL` |
| `MaxInputBytes` | Maximum serialized input payload size in bytes | `NULL` (64 KiB on external surfaces) |
| `DefaultAuditLevel` | Audit logging verbosity (`None`, `Errors`, `Always`) | `Errors` |
| `OperatorExposureOverride` | **Sync-exempt** operator exposure ceiling demotion | `NULL` |
| `OperatorIsInvokableOverride` | **Sync-exempt** emergency kill-switch (`0` disables across all channels) | `NULL` |
| `OperatorMaxCallsPerMinuteOverride` | **Sync-exempt** operator rate-limit ceiling override | `NULL` |

### Policy Intersection (`Code Floor ∩ Release Metadata ∩ Operator Override`)

The central dispatcher (`DispatchRemoteOperationInProcess` in `@memberjunction/core`) evaluates every invocation across every channel (`GraphQL`, `ExternalGraphQL`, `ExternalREST`, `InProcess`, `MCP`, `A2A`) using strict intersection:

1. **Exposure ceiling (`min`)**: `EffectiveExposureTier = min(CodeFloor, ReleaseMetadata, OperatorExposureOverride)`. Metadata can only tighten a code floor, and an operator override can only demote further. Uncataloged operations fail closed to `Internal`.
2. **Side-effect class (`max`)**: `max(CodeFloor, ReleaseMetadata)` (`Admin > Write > Read`).
3. **Rate limit / payload cap / timeout / concurrency (`min`)**: the strictest positive bound across code, metadata, and operator overrides wins.
4. **Principal allowlist (`∩`)**: intersection of non-empty principal allowlists.
5. **Kill-switch (`AND`)**: `OperatorIsInvokableOverride === false` immediately blocks invocation on every channel and is preserved across `mj sync push` by `MJRemoteOperationEntityServer`.
6. **Fail-closed API-key scopes**: API-key callers invoking an operation with no declared `RequiredScope` fail closed onto the `remoteop:execute` scope rather than bypassing scope authorization. Operations spanning multiple capability families override `GetRequiredScopes()` (for example `MJ.SaveEntityGraph` checks per-entity `entity:create`/`entity:update`/`entity:delete` across all companion records, and `ExcelAddin.EvaluateCustomFunction` enforces `query:run` when `Kind === 'Query'`).

### Code Approval & Client-Safe CodeGen Split

- `MJRemoteOperationEntityServer` restricts creation, deletion, and writes to code, libraries, approval status, scopes, exposure governance, and operator overrides to **Owner** principals.
- Editing `Code`, `Libraries`, `Description`, `GenerationType`, `RequiredScope`, `ExposureTier`, `AllowedPrincipalClasses`, or `AuthorizationID` resets `CodeApprovalStatus = 'Pending'` and clears approval stamps.
- Approving code refuses self-approval via `MJ: Record Changes` history and stamps `CodeApprovedByUserID` and `CodeApprovedAt` strictly server-side.
- `RemoteOperationGeneratorBase` emits client-safe typed shells into `remote_operations.ts` (never `@RegisterClass`, `InternalExecute`, or server library imports) and always emits the sibling server-only file `remote_operations.server.ts` exporting `LoadGeneratedRemoteOperationsServer()` (automatically imported by `@memberjunction/core-entities-server` via `@memberjunction/core-entities/remote-operations-server`). Manual operation shells remain emitted even when toggled `Disabled` so hand-authored subclasses stay build-safe while runtime dispatch enforces `Status === 'Active'`.

## Wire-Level External Surfaces (`/graphql/ops` and `/api/v1/ops/:opName`)

External portals and customer-facing web/mobile apps should not connect to the full administrative GraphQL endpoint (`RunView`, `RunViews`, generic entity CRUD). When `externalOpsSurface.enabled` (`MJ_EXTERNAL_OPS_ENABLED=true`) is enabled in `mj.config.cjs`, MJServer mounts two isolated external surfaces through `ApiRoute()`:

1. **Pruned External GraphQL (`ApiRoute('/graphql/ops')`)**: an isolated HTTP-only TypeGraphQL schema exposing ONLY `ExternalOpsHealth` (Query) and `ExecuteRemoteOperation` (Mutation). Generic `RunView`, `RunViews`, `Get*`, `Create*`, `Update*`, `Delete*`, `TransactionGroup`, and unmounted WebSocket subscriptions do not exist in this schema. Dispatches strictly with `Channel: 'ExternalGraphQL'`.
2. **Hardened External REST (`ApiRoute('/api/v1/ops/:opName')`)**: dispatches strictly with `Channel: 'ExternalREST'`.
   - `GET /:opName` is allowed ONLY when the request carries zero authentication/cookie headers AND the operation's effective policy is `PublicAnonymous` + `Read`; all other `GET` calls return HTTP `405` (`Allow: POST`).
   - `POST /:opName` enforces `Content-Type: application/json` (`415`), Origin/CSRF validation (`403`), pre-parse `MaxInputBytes` streaming caps (`413`), and `Cache-Control: private, no-store` + `Vary: Authorization, Origin`.

### Thin Core External Portal Operations

Four core external operations allow thin external portals to bootstrap and manage caller-owned profile/settings without generic `RunView` or `BaseEntity` access:

- `Portal.BootstrapSession` (`PublicAnonymous`, `Read`) — minimal session status and available external operation keys (zero entity schema dump).
- `UserProfile.GetMe` (`AuthenticatedExternal`, `Read`, `user:read`) — FLS-safe self-only profile projection.
- `UserSettings.GetMine` (`AuthenticatedExternal`, `Read`, `user:read`) — caller-owned `MJ: User Settings` lookup with bounded keys/prefix.
- `UserSettings.SetMine` (`AuthenticatedExternal`, `Write`, `user:write`) — caller-owned `MJ: User Settings` atomic upsert (with concurrent insert retry, nullable `Value: null` round-trip, key validation, and 32 KiB value cap).

### External Operation Security Checklist

- Never declare `EntityName`, `ExtraFilter`, `SQL`, `RawSQL`, `OrderBy`, `WhereClause`, `FilterClause`, or `QuerySQL` input parameters on any operation with `ExposureTier !== 'Internal'` (enforced statically by `RemoteOperationSurfaceCompliance` in `npm run check:guards`).
- Never mark generic internal operations (`MJ.SaveEntityGraph`, `RecordComparison.Compare`, `Graph.FindPath`, `ExcelAddin.EvaluateCustomFunction`) as external.
- Always derive caller identity strictly from `user` (never accept `UserID` from client input), apply `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` on entity outputs, and throw `PublicRemoteOperationError` only for explicitly safe caller-facing errors.

## Reference implementations

- **AI-authored body**: `MJRemoteOperationEntityServer` (`@memberjunction/core-entities-server`) + the
  `Generate Remote Operation Code` prompt + `remote-operation-generation.template.md`.
- **CodeGen emitter**: `RemoteOperationGeneratorBase` (`@memberjunction/codegen-lib`) → `remote_operations.ts`.
- **Metadata gate**: `RemoteOperationEngineBase` (`@memberjunction/core-entities`).
- **Operations**: `Template.Run` (`@memberjunction/templates`); `RecordProcess.RunNow` (LongRunning, emits
  progress) / `GetRunStatus` / `PauseRun` / `ResumeRun` / `CancelRun` (`@memberjunction/record-set-processor`);
  `Artifact.ImportDocument` / `Artifact.ExportDocument` (Sync) and `Library.ExportCollection` /
  `Library.ImportFolder` (LongRunning with live progress, `@memberjunction/server` — lossless OpenXML & ODF round-trip transfer).
- **Transport**: `DatabaseProviderBase.InternalRouteOperation` → `dispatchRemoteOperationInProcess` (server,
  in `@memberjunction/core`); `GraphQLDataProvider.InternalRouteOperation` (client, `@memberjunction/graphql-dataprovider`);
  the generic `ExecuteRemoteOperationResolver` + `RemoteOperationProgress` subscription (`@memberjunction/server`).

## Status

| Phase | What | Status |
|---|---|---|
| RO-0 | `BaseRemotableOperation` + `IRemoteOperationProvider` + in-process dispatch | ✅ shipped |
| RO-1 | `ExecuteRemoteOperation` resolver + auth chain | ✅ shipped |
| RO-2 | `MJ: Remote Operations` metadata + **CodeGen emitter** + `RemoteOperationEngineBase` cache | ✅ shipped |
| RO-3 | LongRunning progress — **attached, in-process AND over-the-wire** (subscription channel) | ✅ shipped · detached fire-and-forget partial |
| RO-4 | **AI-from-Description** operation bodies | ✅ shipped |

See `plans/record-set-processing-and-record-processes.md` §16–§17 for the full design history.

---

## Related Guides & Package References

- [Transport-Layer Architecture Guide](TRANSPORT_LAYER_ARCHITECTURE_GUIDE.md) — How remote operations cross GraphQL/REST/transport boundaries
- [Record Set Processing Guide](RECORD_SET_PROCESSING_GUIDE.md) — Typed `RecordProcess.*` remote operation surface
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — Projecting entity outputs safely across remote calls
- [`packages/GraphQLDataProvider/README.md`](../packages/GraphQLDataProvider/README.md) — Client-side GraphQL provider implementation
- [`packages/MJServer/README.md`](../packages/MJServer/README.md) — Server-side resolvers and transport setup
