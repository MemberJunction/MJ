# Agent Substrate Guide

MemberJunction uses **[Agent Substrate](https://github.com/agent-substrate/substrate)** — originally created by Google and donated to the CNCF as a Sandbox project ([Google Open Source Blog announcement](https://opensource.googleblog.com/2026/11/sandboxing-untrusted-ai-agents-at-scale.html)) — as its Kubernetes-native, [gVisor](https://github.com/google/gvisor)-isolated execution plane for autonomous agent harnesses, persistent Python data-science sessions, headless Chromium remote browsers, and actor-addressed MCP connections.

> **Companion guides:** For the harness runtime contract (`HarnessAgentBase`, adapters, Loop-protocol turns, and `AIPromptRun` accounting), read the **[External Agent Harness Guide](AGENT_HARNESS_GUIDE.md)**. For browser channel concepts above the container runner, read the **[Remote Browser Channel Guide](REMOTE_BROWSER_GUIDE.md)**. For L7 egress policy governance and operator workflows, see **Agent Computer Egress Governance** (`guides/AGENT_COMPUTER_EGRESS_GOVERNANCE_GUIDE.md`, companion PR `#8025`).

---

## 1. Overview & Architecture

Agent Substrate lets MemberJunction give each run, user, or persistent agent instance (for example, a Chief of Staff, research analyst, or coding assistant) an isolated Linux environment ("actor") that:

- Runs inside a **gVisor (`runsc`)** sandbox with zero host mounts and zero plaintext secrets in process environment variables.
- Persists `/workspace` files, SQLite state, and Chromium browser profiles in **S3-compatible object storage (`rustfs`)** via `SNAPSHOT_FIDELITY_ROOTFS`.
- Winds down automatically in two stages when idle, freeing worker node RAM and resuming onto **any** healthy worker node in sub-second time (shell/Python/SQLite) or under 4 seconds (Chromium).
- Authenticates outbound callbacks with short-lived **`actorJwt`** tokens minted by `ate-idp-server` and verified against live MJ agent-run state.

```mermaid
flowchart LR
    subgraph MJAPI["MJAPI / Server Runtime"]
        SSP["SubstrateSandboxProvider\n(@memberjunction/ai-agent-harness)"]
        SCE["SubstrateCodeExecutionBackend\n(@memberjunction/code-execution)"]
        SCR["SubstrateChromeContainerRunner\n(@memberjunction/remote-browser-selfhost)"]
        MCPC["MCPClientManager\n(ate-target-actor header)"]
        MCPS["MCPServer AuthGate\n(SubstrateActorJwtVerifier)"]
        CRED["MJSubstrateCredentialProvider\n(CredentialEngine attestation)"]
    end

    subgraph Bridge["Control-Plane Boundary"]
        JSONB["Connect / gRPC-JSON HTTP Bridge\n(SUBSTRATE_ATE_API_URL)"]
        API["ate-api-server\n(native gRPC svc/api:443)"]
        ROUTER["atenet-router\n(HTTPS :443 / mTLS CONNECT :8444)"]
    end

    subgraph Workers["Kubernetes gVisor Worker Nodes"]
        EXEC["mj-exec-daemon\n(POST /v1/exec, /v1/files)"]
        PY["mj-python-kernel.py\n(POST /v1/kernel/execute)"]
        CH["Headless Chromium\n(CDP :9222)"]
        ATELET["atelet\n(snapshot upload & detach)"]
    end

    subgraph Infra["Cluster Infrastructure"]
        OBJ["Object Store (rustfs)\nzstd ROOTFS snapshots"]
        EGRESS["atenet-egress\n(Envoy L7 MITM + header swap)"]
        IDP["ate-idp-server\n(ES256 actorJwt + JWKS)"]
    end

    SSP -->|"Control.* (JSON)"| JSONB
    SCE -->|"Control.* (JSON)"| JSONB
    SCR -->|"Control.* (JSON)"| JSONB
    JSONB -->|"gRPC"| API

    SSP -->|"POST /v1/exec"| ROUTER
    SCE -->|"POST /v1/kernel/execute"| ROUTER
    SCR -->|"HTTP/WS or mTLS CONNECT :8444"| ROUTER
    MCPC -->|"StreamableHTTP / SSE"| ROUTER

    ROUTER --> EXEC
    ROUTER --> PY
    ROUTER --> CH

    API --- ATELET
    ATELET -->|"async upload / eviction"| OBJ
    EXEC --> EGRESS
    PY --> EGRESS
    CH --> EGRESS
    EGRESS -->|"mTLS FetchSecret"| CRED
    EGRESS -->|"mint actorJwt"| IDP
    EGRESS -->|"Bearer actorJwt"| MCPS
    MCPS -.->|"verify JWKS"| IDP
```

### Package Map

| Layer | Package / Path | Primary Symbols |
|---|---|---|
| Sandbox provider & registry | [`packages/AI/AgentHarness/src/sandbox/SubstrateSandboxProvider.ts`](../packages/AI/AgentHarness/src/sandbox/SubstrateSandboxProvider.ts) | `SubstrateSandboxProvider`, `SubstrateActorRegistry`, `BuildSubstrateActorName`, `BuildForkedSubstrateActorName` |
| Remote exec transport | [`packages/AI/AgentHarness/src/sandbox/SubstrateExecExecutor.ts`](../packages/AI/AgentHarness/src/sandbox/SubstrateExecExecutor.ts) | `SubstrateExecExecutor`, `SubstrateExecFrame` |
| Control-plane client & egress compiler | [`packages/AI/AgentHarness/src/substrate/SubstrateControlClient.ts`](../packages/AI/AgentHarness/src/substrate/SubstrateControlClient.ts) | `ISubstrateControlClient`, `HttpSubstrateControlClient`, `CompileSubstrateEgressRules`, `MapSnapshotFidelityToWire`, `NormalizeSubstrateVersion`, `SubstrateVersionsEqual`, `SUBSTRATE_SECRET_PLACEHOLDER` |
| Secret provider (mTLS server side) | [`packages/AI/AgentHarness/src/substrate/MJSubstrateCredentialProvider.ts`](../packages/AI/AgentHarness/src/substrate/MJSubstrateCredentialProvider.ts) | `MJSubstrateCredentialProvider`, `ParseMjSecretUri`, `ParseActorSpiffeId`, `SubstrateCredentialError` |
| Harness workload daemon (Go) | [`packages/AI/AgentHarness/docker/substrate-harness-workload/main.go`](../packages/AI/AgentHarness/docker/substrate-harness-workload/main.go) | `mj-exec-daemon` (`/healthz`, `/v1/exec`, `/v1/files`) |
| Stateful code execution backend | [`packages/Actions/CodeExecution/src/SubstrateCodeExecutionBackend.ts`](../packages/Actions/CodeExecution/src/SubstrateCodeExecutionBackend.ts) | `SubstrateCodeExecutionBackend`, `SubstrateCodeExecutionOptions` |
| Python 3.12 kernel daemon | [`packages/Actions/CodeExecution/docker/python-sandbox/server.py`](../packages/Actions/CodeExecution/docker/python-sandbox/server.py) | `mj-python-kernel.py` (`/healthz`, `/v1/kernel/execute`, `/v1/kernel/cancel`) |
| Code limits & worker isolation | [`packages/Actions/CodeExecution/src/limits.ts`](../packages/Actions/CodeExecution/src/limits.ts), [`WorkerPool.ts`](../packages/Actions/CodeExecution/src/WorkerPool.ts) | `CODE_EXECUTION_LIMITS`, `ResolveExecutionLimits`, `BuildWorkerEnvironment` |
| Governed code action | [`packages/Actions/CoreActions/src/custom/code-execution/execute-code.action.ts`](../packages/Actions/CoreActions/src/custom/code-execution/execute-code.action.ts) | `ExecuteCodeAction` (`enableBridge`, `maxBridgeCalls`, `allowedEntities`, `allowedActions`) |
| Remote browser runner | [`packages/AI/RemoteBrowser/Providers/SelfHost/src/substrate-chrome-container-runner.ts`](../packages/AI/RemoteBrowser/Providers/SelfHost/src/substrate-chrome-container-runner.ts) | `SubstrateChromeContainerRunner`, `SubstrateCdpRoutingMode`, `SubstrateRouterTlsOptions` |
| MCP client routing | [`packages/AI/MCPClient/src/MCPClientManager.ts`](../packages/AI/MCPClient/src/MCPClientManager.ts), [`types.ts`](../packages/AI/MCPClient/src/types.ts) | `MCPConnectionConfig.SubstrateActorTarget`, `MCPConnectOptions.SubstrateActorTarget` |
| MCP server JWT verification | [`packages/AI/MCPServer/src/auth/SubstrateActorJwtVerifier.ts`](../packages/AI/MCPServer/src/auth/SubstrateActorJwtVerifier.ts), [`AuthGate.ts`](../packages/AI/MCPServer/src/auth/AuthGate.ts) | `SubstrateActorJwtVerifier`, `AuthGateConfig.SubstrateActorJwt` |
| Local cluster bootstrap | [`scripts/dev/setup-substrate-kind.sh`](../scripts/dev/setup-substrate-kind.sh) | Pinned `kind` + `ate-system` + `mj-exec-daemon` setup |

---

## 2. Core Concepts & Lifecycle

### Actor Scopes & Deterministic Naming

`SubstrateSandboxProvider` maps each MJ `WorkspaceKey` (`Scope`, `AgentId`, `UserId`, `RunId`) to a collision-resistant DNS-1123 actor label (max 63 characters) via `BuildSubstrateActorName`:

| Scope | Naming Pattern | Ephemeral? | Lifetime & Typical Use |
|---|---|---|---|
| `'run'` | `run-<runSlug>-<hash8>` | Yes | Fresh sandbox deleted on run completion/failure/cancellation (unless paused for `awaiting_feedback`). |
| `'agent'` | `agent-<agentSlug>-<hash8>` | No | Durable workspace shared across runs of a single agent. |
| `'agent-user'` | `au-<agentSlug>-<userSlug>-<hash8>` | No | **Default.** Durable per-agent, per-user workspace — the pattern used for persistent agent instances belonging to any MJ agent (for example, a Chief of Staff, analyst, or operations agent). |
| Copy-on-write fork | `fork-<runSlug>-<agentSlug>-<hash8>` | Yes | Ephemeral branch actor created from a snapshot tag via `BuildForkedSubstrateActorName` (`Concurrency: 'fork'`). |

The 8-character suffix (`shortStableHash`) is a SHA-256 digest of the JSON-encoded structured tuple `[Scope, AgentId, UserId, RunId]`, preventing hyphen-boundary collisions (such as `(a-b, c)` vs `(a, b-c)`).

Other subsystems use strictly disjoint actor-name prefixes:

- **Code execution (`SubstrateCodeExecutionBackend.BuildActorName`):**
  - Ephemeral: `code-<py|js>-eph-<uuid16>` (disjoint from durable sessions so ephemeral teardown can never delete a durable actor).
  - Durable (`statefulSessionId` provided): `code-<py|js>-s-<slug>-<hash8>` (blank/whitespace `statefulSessionId` is rejected explicitly).
- **Remote browser (`SubstrateChromeContainerRunner`):** `br-<slug>` (or `br-<slug>-<hash8>` when normalized or truncated).

### Snapshot Fidelity (`preferredFidelity`)

`MapSnapshotFidelityToWire` translates MJ's `SubstrateSnapshotFidelity` values to `ateapi.v1.SnapshotFidelity`:

| MJ `preferredFidelity` | Wire Enum | Behavior |
|---|---|---|
| `'DISK'` *(default)* | `SNAPSHOT_FIDELITY_ROOTFS` | **Day-1 portable baseline.** Persists rootfs, `/workspace`, SQLite databases, and Chromium profiles across GKE/EKS/AKS/`kind`/arm64. Cold wakes start fresh processes on top of the preserved filesystem. |
| `'ROOTFS'` | `SNAPSHOT_FIDELITY_ROOTFS` | Explicit alias for `SNAPSHOT_FIDELITY_ROOTFS`. |
| `'VOLUMES'` | `SNAPSHOT_FIDELITY_VOLUMES` | Persists volume mounts only. |
| `'MEMORY'` | `SNAPSHOT_FIDELITY_MEMORY` | Optional turbo fast-path capturing RAM + rootfs when supported by the runtime (the control plane may downgrade or require compatible nodes). |

> **Important `ateapi.proto` invariant:** Because `ActorTemplate.snapshotConfig.preferred_fidelity` defaults to `SNAPSHOT_FIDELITY_MEMORY` when omitted upstream, `SubstrateSandboxProvider.ensureTemplateFidelity` **refuses** to proceed if a template omits `preferredFidelity` or conflicts with the requested non-`MEMORY` fidelity (including MJ's default `'DISK'`). `CreateActor` never accepts a per-actor `preferredFidelity`.

### Two-Stage Automated TTL Wind-Down

Upstream Agent Substrate cleanly splits idle wind-down into two cooperating layers:

1. **Layer 1 — Warm Idle TTL (MJ Orchestrator):** After a durable actor finishes a run with `outcome === 'success'`, `SubstrateSandboxProvider` keeps it warm in RAM for `warmIdleTtlSeconds` (default `300s`). When the generation-fenced idle timer fires with no active lease or recovery activity, MJ calls `Control.SuspendActor` with `DURABILITY_MODE_ASYNCHRONOUS`. Setting `warmIdleTtlSeconds: 0` suspends immediately on finalize.
2. **Layer 2 — Node Cache Upload & Eviction (`atelet`):** Once suspended, Substrate's built-in `atelet` daemon asynchronously uploads the zstd-compressed snapshot to object storage (`--snapshot-upload-delay`) and then evicts the local snapshot from the worker node (`--snapshot-detach-delay`). After eviction, `assignedNode` and snapshot locality are empty — the actor is completely node-independent and resumes onto any healthy worker node on demand.

```text
RUNNING (warm RAM)
   │  warmIdleTtlSeconds expires (no active lease)
   ▼
SuspendActor(DURABILITY_MODE_ASYNCHRONOUS)
   │
   ▼
SUSPENDED (local on worker node, durableState = PENDING)
   │  atelet --snapshot-upload-delay
   ▼
SUSPENDED (uploaded to rustfs/S3, durableState = COMPLETED)
   │  atelet --snapshot-detach-delay
   ▼
SUSPENDED (detached / evicted from worker node)
   │  next Provision() / ResumeActor()
   ▼
RUNNING on any healthy worker node (snapshot pulled from object store)
```

### Capabilities: Hibernation, Checkpointing, and Forking

`SubstrateSandboxProvider.Capabilities` declares all three advanced lifecycle flags as `true`:

- **`SupportsHibernation: true`** — `Finalize(handle, 'awaiting_feedback')` calls `CreateHibernationCheckpoint(handle)`, which synchronously suspends the actor (`DURABILITY_MODE_SYNCHRONOUS`), creates a unique monotonic snapshot tag (`await-<runSegment>-v<revision>-<uniqueToken>`), and returns a `SandboxCheckpointResult` containing `Atespace`, `ActorName`, `TagName`, `Revision`, `Generation`, `OriginalEphemeral`, `OriginalScope`, `ActorUid`, `ActorVersion`, and (for forks) `SourceTagAtespace`, `SourceTagName`, and `ForkTagRefId`.
  - When `HarnessAgentBase` persists the checkpoint metadata (`__substrateCheckpoint` in run data), it passes `{ DeferSupersededTagReclamation: true }` and calls `ReclaimPendingSupersededTag(handle)` only **after** terminal `AwaitingFeedback` state commits.
  - On continuation (`r2`), `Provision` validates `remoteState`, `priorBinding.Status === 'Suspended'`, `LastCheckpointTag`, `Generation`, `ActorUid`, and `ActorVersion` before resuming — failing loudly on checkpoint divergence.
  - Abandoned pauses are reclaimed via `ReclaimAbandonedCheckpoint(checkpoint)` using a non-advancing lease: durable actors (`OriginalEphemeral === false`) or actors that have moved past the checkpoint only have the **obsolete tag** deleted, never the live workspace.
- **`SupportsCheckpoints: true`** — `CheckpointStep(handle, stepId, { ResumeAfterCheckpoint })` captures a run-scoped, idempotent tag (`step-<runSegment>-<stepSegment>`). Same-step retries inspect `GetTag` to confirm source-actor ownership and `SNAPSHOT_STORAGE_STATE_COMPLETED`. When `sandbox.substrate.checkpointOnStep` is `true`, `HarnessAgentBase` calls this after each clean turn and stores `__substrateStepCheckpoint`.
- **`SupportsForking: true`** — Two APIs support copy-on-write branching:
  - `ForkFromTag(branchKey, sourceTagName, config)` provisions an ephemeral branch actor seeded from an existing tag (`Concurrency: 'fork'`).
  - `ForkFromHandle(parentHandle, branchKey, config)` snapshots the live parent via `CheckpointStep` (`ResumeAfterCheckpoint: true`), inherits the parent's `atespace`, `ateApiAddress`, `ateRouterAddress`, and `actorTemplate*`, and forks a branch actor.
  - Active forks hold reference entries in `SubstrateActorRegistry` (and the process-wide singleton registry) so `ReclaimTag` refuses to delete a parent tag while any live or pending-cleanup fork still depends on it.

### Concurrency & Lease Coordination

- `SubstrateActorRegistry` is backed by MJ's `BaseSingleton` so module duplication never splits leases, tag references, or recovery state.
- `Concurrency: 'queue'` (default) waits in FIFO order (honoring `AbortSignal`); `Concurrency: 'fail'` throws immediately when locked; `Concurrency: 'fork'` branches from `SourceSnapshotTag`.
- By default (`coordinationMode: 'single-host'`), locking is strictly **in-process**. Multi-host deployments sharing durable actors across MJAPI replicas must pass `coordinationMode: 'distributed'` with an `ISubstrateWorkspaceCoordinator` implementation (omitting it fails closed in the constructor).
- `ReleaseLease(handle)` releases in-process ownership without deleting a suspended remote actor, preventing lease deadlock if checkpoint metadata persistence fails.

---

## 3. Security & Isolation Model

### Sandbox Boundary & Host Environment Isolation

- **gVisor (`runsc`):** Actor pods run under a user-space kernel (`Linux actor 4.19.0-gvisor`), blocking privileged syscalls such as `mount -t tmpfs` and omitting host paths (`/Users`, `/host`).
- **Host spawn allowlists:** `packages/AI/AgentHarness/src/sandbox/HostEnvironment.ts` provides `BuildHostEnvironment` with explicit allowlists (`LOCAL_HARNESS_ENV_ALLOWLIST`, `DOCKER_CLI_ENV_ALLOWLIST`) so MJAPI never leaks database credentials or signing keys to child CLI processes. Similarly, `WorkerPool.ts` uses `BuildWorkerEnvironment` (`WORKER_ENV_ALLOWLIST`) when forking local `isolated-vm` worker processes.

### Zero Plaintext Secrets Inside Actor Pods

When `HarnessAgentBase` targets `provider: 'substrate'`, real secrets are replaced with `SUBSTRATE_SECRET_PLACEHOLDER` (`'ate-placeholder'`) inside the sandbox environment. The real credential is swapped onto outbound HTTPS headers at the `atenet-egress` Envoy L7 MITM gateway.

MJ's control-plane secret provider (`MJSubstrateCredentialProvider`) implements `substrate.credprovider.v1.CredentialProvider/FetchSecret` with four fail-closed checks:

1. **mTLS caller pinning:** Peer certificate URI SAN must match `allowedCallerSpiffeIds` (default: `spiffe://cluster.local/ns/ate-system/sa/atenet-egress`).
2. **URI & SPIFFE parsing:** Validates `ate-secret://mj.local/<agentId>/<credentialId>/<fieldKey>` (`ParseMjSecretUri`) and `spiffe://<domain>/actor/<atespace>/<actorName>` or `spiffe://<domain>/atespace/<atespace>/actor/<actorName>` (`ParseActorSpiffeId`).
3. **Actor-to-run attestation & agent binding:** Looks up `(atespace, actorName)` in `SubstrateActorRegistry`, requiring `Status === 'Running'` and `binding.AgentId === parsedUri.AgentId`.
4. **Governance & policy check:** Delegates to the injected `resolveSecret` callback backed by `CredentialEngine` + `MJ: AI Agent Credentials` + `AgentUserPolicyEngine`, failing closed if missing, expired, or ungranted.

### `actorJwt` Identity Verification (`MCPServer`)

For keyless callbacks from sandboxed actors back into MJ's `MCPServer`, `CompileSubstrateEgressRules` attaches an `actorJwt` replacement effect on the MCP host rule (`Authorization: Bearer `, `expirationSeconds: 900`, audience defaulting to `https://${mcpHost}`).

`SubstrateActorJwtVerifier` (wired through `AuthGateConfig.SubstrateActorJwt` in `packages/AI/MCPServer/src/auth/AuthGate.ts`) verifies incoming tokens whose payload carries `sub: actor/<atespace>/<actorName>`:

- Accepts **`RS256` and `ES256`** signatures only (`ES256` verified with IEEE P1363 encoding), fetching keys from `JwksUri` with a one-time cache refresh on unknown `kid` for key rotation.
- Validates `iss`, `aud`, `exp`, and `nbf` with configurable `ClockSkewSeconds` (default `30`).
- **Active-run attestation:** Even while a token's cryptographic `exp` is still valid, `Verify` invokes `ResolveRun(atespace, actorName)` and returns **`403 Forbidden`** (`code: 'actor_run_inactive'`) whenever the bound run is missing or not in `'Running'` status.

### Default-Deny Egress Policy Compilation

`CompileSubstrateEgressRules` translates `HarnessNetworkPolicy` into Substrate's default-deny `EgressPolicy`:

| `NetworkPolicy` | Compiled Rules |
|---|---|
| `'none'` | Empty rule list (`[]`) — blocks all outbound DNS, TCP, and UDP. |
| `'mcp-only'` *(default)* | Allows HTTPS `:443` only to `DEFAULT_LLM_VENDOR_HOSTS` (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`, or custom `llmVendorHosts`) plus `mcpServerHost` with `actorJwt` header injection. |
| `'allowlist'` | `'mcp-only'` hosts plus explicit `allowedHosts` (and matching `CredentialInjectionRules`). |
| `'open'` | Wildcard HTTPS (`*`) on `:443`, plus dedicated rules for any host with `CredentialInjectionRules` or `actorJwt`. |

For full operator governance, egress allowlist workflows, and defense-in-depth rules, see **Agent Computer Egress Governance** (`guides/AGENT_COMPUTER_EGRESS_GOVERNANCE_GUIDE.md`, companion PR `#8025`).

### Conditional Preconditions & Recovery Ledger Safety

Every destructive or state-transitioning operation guards against deleting a replacement or concurrently recovered actor:

- **Conditional `uid` + `version` preconditions:** Both `DeleteActor` (`DeleteOptions`) and `ResumeActor` (`ResumeActorRequest.Options`) carry the observed `metadata.uid` and `metadata.version`.
- **Lossless `int64` versions:** ProtoJSON encodes `int64` versions as decimal strings (`"3"`). `HttpSubstrateControlClient` quotes unquoted 16+-digit version integers before `JSON.parse`, and `NormalizeSubstrateVersion` / `SubstrateVersionsEqual` compare numeric and string representations losslessly.
- **Process-wide `SubstrateRecoveryLedger`:** Backed by `BaseSingleton` so even isolated `SubstrateActorRegistry` instances in the same process coordinate:
  - `BeginProvisioning` / `EndProvisioning` (`IsProvisioning`) — prevents reconciliation from deleting an actor while an unconfirmed provision is in flight (defers without clearing the pending cleanup record).
  - `RecordRecovery` / `ReleaseOwner` (`HasActiveOwner`, `GetSeq`) — advances a monotonic recovery sequence so stale cleanups cannot delete an actor recovered via idempotent same-version `ResumeActor`.
  - `BeginReconciliation` / `EndReconciliation` (`IsReconcilingTarget`) — if a sibling registry is actively deleting the same `(uid, version)`, `Provision` fences it by calling `SuspendActor` first so the in-flight conditional delete aborts with `412`.
- **Strict UID ownership:** Compensation deletes during failed `Provision` or `Finalize` require an authoritative `metadata.uid` returned by `CreateActor` — providers never adopt a `ResumeActor` UID as creation ownership and never issue blind unconditioned deletes against running or durable actors.

---

## 4. Configuration & Environment Variables Reference

### Environment Variables

| Variable | Default | Required | Subsystem & Purpose |
|---|---|---|---|
| `SUBSTRATE_ATE_API_URL` | `http://127.0.0.1:8080` *(empty in CodeExecution)* | Yes for provisioning / ephemeral / lifecycle | HTTP base URL of the Connect/gRPC-JSON bridge fronting `ate-api-server` (`svc/api:443`). |
| `SUBSTRATE_ATE_API_TOKEN` | *(unset)* | Optional | Optional bearer token sent as `Authorization: Bearer <token>` on `Control.*` requests. |
| `SUBSTRATE_ATE_ROUTER_URL` | `http://127.0.0.1:8000` *(empty in CodeExecution)* | Yes for exec / code / browser | Base URL of `atenet-router` (`ate-target-actor` HTTP/WS/CONNECT routing). |
| `SUBSTRATE_ATESPACE` | `mj-default` | Optional | Default Substrate atespace for `SubstrateSandboxProvider` (also read by `setup-substrate-kind.sh` and `run-substrate-redteam.mjs`). |
| `SUBSTRATE_ACTOR_TEMPLATE` | `mj-harness-sandbox` | Optional | Default Golden Snapshot `ActorTemplate` name for harness workloads. |
| `SUBSTRATE_CODE_ROUTER_URL` | Falls back to `SUBSTRATE_ATE_ROUTER_URL` | Optional | Overrides `atenet-router` URL specifically for `SubstrateCodeExecutionBackend`. |
| `SUBSTRATE_CODE_ATESPACE` | `mj-code` | Optional | Atespace used by `SubstrateCodeExecutionBackend`. |
| `SUBSTRATE_BROWSER_ATESPACE` | `mj-browser` | Optional | Atespace used by `SubstrateChromeContainerRunner`. |
| `SUBSTRATE_ROUTER_CA_CERT` | *(unset)* | Optional (required for TLS/mTLS) | PEM CA trust bundle verifying `atenet-router`'s serving certificate (`SubstrateChromeContainerRunner`). |
| `SUBSTRATE_ROUTER_CLIENT_CERT` | *(unset)* | Optional (required for mTLS) | PEM SPIFFE client certificate chain presented to `atenet-router` (`:443` / `:8444`). |
| `SUBSTRATE_ROUTER_CLIENT_KEY` | *(unset)* | Optional (required for mTLS) | PEM private key matching `SUBSTRATE_ROUTER_CLIENT_CERT`. |
| `SUBSTRATE_ROUTER_SERVERNAME` | Router URL hostname | Optional | TLS SNI server name override (e.g., `atenet-router.ate-system.svc`). |
| `SUBSTRATE_ACTOR_JWT_ISSUER` | *(unset; pass to `SubstrateActorJwtConfig.Issuer`)* | Yes for `actorJwt` | Expected `iss` claim from `ate-idp-server` (documented in `SubstrateActorJwtVerifier.ts`). |
| `SUBSTRATE_IDP_JWKS_URI` | *(unset; pass to `SubstrateActorJwtConfig.JwksUri`)* | Yes for `actorJwt` | JWKS URL for `ate-idp-server` signing keys (documented in `SubstrateActorJwtVerifier.ts`). |
| `MJ_PYTHON_WORKSPACE_DIR` | `/workspace` | Optional | Inside-actor workspace directory read by `mj-python-kernel.py`. |
| `MJ_PYTHON_SKIP_PREIMPORTS` | *(unset)* | Optional | Set to `1` inside `mj-python-kernel.py` to skip pre-importing data-science libraries (used in minimal/unit-test environments). |
| `PORT` | `80` | Optional | Listening port inside the `mj-exec-daemon` container. |

### Bootstrap & Red-Team Script Variables

| Variable | Default | Purpose |
|---|---|---|
| `KIND_CLUSTER_NAME` | `mj-substrate-test` | Cluster name created by `scripts/dev/setup-substrate-kind.sh` (kube context `kind-<name>`). |
| `SUBSTRATE_REV` | `6a1ae7c539e9280124dd001422422a39f1132a7a` | Pinned upstream `agent-substrate/substrate` commit checked out by `setup-substrate-kind.sh`. |
| `SUBSTRATE_ATE_API_SERVICE` | `api` | Upstream Kubernetes Service name in namespace `ate-system`. |
| `SUBSTRATE_ATE_API_SERVICE_PORT` | `443` | Upstream native gRPC port on `svc/api`. |
| `HARNESS_CLI_PACKAGES` | *(empty)* | Build arg passed to the `mj-exec-daemon` Docker build (e.g., `'@anthropic-ai/claude-code'`). |
| `HARNESS_CLI` | *(unset)* | Verifies a specific CLI binary exists in the built image. |
| `ALLOW_NO_HARNESS_CLI` | `0` | Set to `1` to skip CLI verification for a daemon-only test image. |
| `SUBSTRATE_PROXY_PORT` | `18089` | Local port used by `scripts/dev/run-substrate-redteam.mjs`. |
| `RUN_SANDBOX_REDTEAM` | *(unset)* | Set to `1` to enable `SandboxRedTeam.e2e.test.ts` (`SUBSTRATE_LIVE=1` adds live cluster tests). |

### Key Programmatic Option Fields

- **`SubstrateSandboxOptions`** (`packages/AI/AgentHarness/src/types.ts`): `atespace`, `actorTemplateAtespace`, `actorTemplateName`, `actorTemplateImage` (digest-pinned `repo@sha256:...` for auto-creating missing templates), `ateApiAddress`, `ateRouterAddress`, `warmIdleTtlSeconds` (default `300`), `preferredFidelity` (default `'DISK'`), `allowedHosts`, `mcpServerHost`, `llmVendorHosts`, `checkpointOnStep`.
- **`SubstrateCodeExecutionOptions`** (`packages/Actions/CodeExecution/src/SubstrateCodeExecutionBackend.ts`): `routerBaseUrl`, `ateApiBaseUrl`, `ateApiToken`, `atespace` (`'mj-code'`), `actorTemplateAtespace`, `pythonTemplateName` (`'mj-python-datascience'`), `nodeTemplateName` (optional; required for stateful JS), `cleanupTimeoutMs` (`5000`).
- **`SubstrateChromeContainerRunnerOptions`** (`packages/AI/RemoteBrowser/Providers/SelfHost/src/substrate-chrome-container-runner.ts`): `ateApiBaseUrl`, `ateApiToken`, `ateRouterBaseUrl`, `cdpRoutingMode` (`'router-proxy' | 'gateway-path'`), `useConnectTunnel` (`false`), `connectRouterBaseUrl`, `actorDnsSuffix` (`'actors.resources.substrate.ate.dev'`), `cdpActorPort` (`9222`), `routerTls`, `atespace` (`'mj-browser'`), `actorTemplateAtespace`, `actorTemplateName` (`'mj-chromium-headless'`), `viewerBaseUrl` (`'http://localhost:4200/remote-browser/live'`), `suspendOnRelease` (`false`), `warmIdleTtlSeconds` (`300`), `onReleaseError`.

---

## 5. Runtime Subsystems

### Harness Command Execution (`SubstrateExecExecutor` + `mj-exec-daemon`)

- `mj-exec-daemon` (`packages/AI/AgentHarness/docker/substrate-harness-workload/main.go`) listens on `:80` (override via `PORT`) and serves:
  - `GET /healthz` — readiness probe returning `200 ok`.
  - `POST /v1/exec` — executes a command with minimal env (`PATH`, `HOME=/workspace`, `TERM=xterm-256color`), forwards CA bundle vars (`SSL_CERT_FILE`, `SSL_CERT_DIR`, `CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`) so tools trust `atenet-egress` MITM leaf certs, and streams `application/x-ndjson` frames (`stdout`, `stderr`, `error`, `exit`).
  - `PUT|GET /v1/files?path=<rel>` — workspace-contained file staging and retrieval under `/workspace` (returns `403` on path traversal).
- `SubstrateExecExecutor` sends `ate-target-actor: <atespace>/<actorName>` on every `POST /v1/exec` call and enforces strict framing:
  - **Stdin contract:** Callers must write synchronously after `Run()` returns and call `.end()`; writes after HTTP dispatch fail explicitly.
  - **Transport integrity:** Requires **exactly one** terminal `{"type":"exit","code":<int>}` frame. Empty bodies, truncated streams, malformed JSON, duplicate exit frames, or trailing frames resolve `ExitCode` to `null`.

### Stateful Python Code Execution (`SubstrateCodeExecutionBackend`)

- `CodeExecutionService` routes any request where `params.language === 'python'` or `params.statefulSessionId !== undefined` directly to `SubstrateCodeExecutionBackend` without initializing the local `isolated-vm` pool.
- Pure stateless JavaScript stays on the local `isolated-vm` `WorkerPool`. Stateful JavaScript requires an explicit custom `nodeTemplateName` implementing `/v1/kernel/execute`; otherwise it is rejected explicitly.
- Ephemeral executions require `ateApiBaseUrl` (`SUBSTRATE_ATE_API_URL`) so temporary actors are created and deterministically deleted under creation-ownership tracking. Router-only mode (`ateApiBaseUrl === ''`) is allowed **only** for pre-provisioned durable `statefulSessionId` actors.
- A single absolute end-to-end deadline covers provisioning, router-404 reprovisioning retry (once), and kernel execution. On abort/deadline, the client posts best-effort cancellation to `POST /v1/kernel/cancel`.
- The Python 3.12 kernel image (`packages/Actions/CodeExecution/docker/python-sandbox/Dockerfile` + `server.py`) installs and pre-imports `pandas` (`pd`), `polars` (`pl`), `numpy` (`np`), `duckdb`, `matplotlib` (`Agg` backend), and `openpyxl` (plus `pypdf` installed in the image).
  - Endpoints: `GET /healthz`, `POST /v1/kernel/execute`, `POST /v1/kernel/cancel`.
  - Runs inside a supervised persistent worker subprocess with serialized execution, guaranteed `sys.stdout`/`sys.stderr` restoration, server-side deadline enforcement (killing and replacing the worker with `kernelReset: true` on timeout/cancel), Linux `RLIMIT_AS` enforcement (always updating both down and back up to the hard limit), and strict JSON (`allow_nan=False`).
  - Under `DISK`/`ROOTFS` fidelity, `/workspace` files survive suspend/resume while in-memory kernel variables persist while warm and reset on cold wake.

### Governed Code Bridge & Resource Limits

`CODE_EXECUTION_LIMITS` (`packages/Actions/CodeExecution/src/limits.ts`) clamps caller-supplied limits in the service layer:

- `timeoutSeconds`: default `30`, min `1`, max `120`.
- `memoryLimitMB`: default `128`, min `8`, max `512` (floored to integer MB).

`ExecuteCodeAction` (`packages/Actions/CoreActions/src/custom/code-execution/execute-code.action.ts`) reuses the shared `ExecuteCodeServiceProvider.Instance.GetService()` pool and supports the governed `RuntimeActionBridge` when `enableBridge=true`:

- Requires an authenticated `params.ContextUser` (fails with `MISSING_CONTEXT_USER` otherwise).
- Resolves `allowedActions` (names or UUIDs) against `ActionEngineServer.Instance.Actions` and scopes `allowedEntities`.
- Meters bridge invocations with `maxBridgeCalls` (clamped `1–100`, default `50`) and forwards `bridgeHandlers` + `maxBridgeCalls` to `CodeExecutionService`.
- Currently supports `enableBridge=true` for **`javascript`** executions only (non-JS returns `UNSUPPORTED_BRIDGE_LANGUAGE`).

### Self-Hosted Chromium / CDP Remote Browser (`SubstrateChromeContainerRunner`)

`SubstrateChromeContainerRunner` implements `IChromeContainerRunner` for headless Chromium actors listening on port `9222`:

- **Two CDP routing modes (`cdpRoutingMode`):**
  - `'router-proxy'` *(default)*: Starts a loopback HTTP + WebSocket proxy on `127.0.0.1:0` that injects `ate-target-actor: <atespace>/<actor>` on every discovery (`/json/version`, `/json/list`) and WebSocket `Upgrade` request, rewriting `webSocketDebuggerUrl` back to `ws://127.0.0.1:<localPort>` so unmodified Playwright `connectOverCDP()` attaches cleanly.
  - `'gateway-path'`: Returns `${wsBase}/devtools/browser/${atespace}/${actorName}` for deployments using an external path-translating gateway.
- **mTLS `CONNECT` tunneling for port `9222` (`useConnectTunnel: true`):** Upstream `atenet-router` exposes mTLS `CONNECT` on `:8444`. The runner opens a TLS socket with `routerTls` (or `SUBSTRATE_ROUTER_*` env vars), sends `CONNECT <actor>.<atespace>.<actorDnsSuffix>:<cdpActorPort> HTTP/1.1` with `ate-target-actor` on the outer `CONNECT` request (default suffix: `actors.resources.substrate.ate.dev`), and sends `Host: 127.0.0.1:9222` inside the tunnel because Chromium's DevTools HTTP handler rejects non-IP, non-localhost `Host` headers.
- **Lifecycle:** Per-actor serialized queue (`serializeActorOp`), single-flight retryable `Release()`, optional `suspendOnRelease` (preserves cookies/`localStorage` across suspend/resume), and generation-fenced idle reclamation (`warmIdleTtlSeconds`, default `300s`).

### MCP Client (`substrateActorTarget`) & MCP Server (`actorJwt`)

- **Outbound (`MCPClientManager`):** `MCPConnectionConfig.SubstrateActorTarget` and runtime `MCPConnectOptions.SubstrateActorTarget` accept `<atespace>/<actorName>`. When set, `MCPClientManager` injects `ate-target-actor` on `StreamableHTTP` and `SSE` transports. Changing `SubstrateActorTarget` on an active connection automatically disconnects and reconnects cleanly rather than reusing a connection bound to the previous actor.
- **Inbound (`AuthGate` + `SubstrateActorJwtVerifier`):** `AuthGate.ts` inspects Bearer JWT payloads for `sub` starting with `actor/`. When `AuthGateConfig.SubstrateActorJwt` is configured, it verifies the token and active MJ run status instead of falling through to standard OAuth validation.

---

## 6. Local Development & Kubernetes Setup

### Single-Command `kind` Bootstrap

Run `scripts/dev/setup-substrate-kind.sh` (prerequisites: `docker`, `kind`, `kubectl`, `go`, `curl`, `jq`):

```bash
# Optional: build a harness CLI into the workload image (or ALLOW_NO_HARNESS_CLI=1 for daemon-only testing)
ALLOW_NO_HARNESS_CLI=1 \
KIND_CLUSTER_NAME=mj-substrate-test \
./scripts/dev/setup-substrate-kind.sh
```

What the script performs:

1. Checks out `agent-substrate/substrate` pinned to `6a1ae7c539e9280124dd001422422a39f1132a7a` at `~/.cache/mj-agent-substrate`.
2. Auto-detects `/dev/kvm`; on hosts without KVM (such as macOS arm64), automatically passes `--sandbox-classes=gvisor`.
3. Creates the `kind` cluster + local registry (`localhost:5001`) via `hack/create-kind-cluster.sh` and runs `go run ./cmd/ate-setup deploy ate-system` with `--credential-provider='{"name":"k8s.io"}'` and `--ingress-allowed-spiffe-ids=spiffe://cluster.local/ns/ate-system/sa/atenet-client`.
4. Installs `kubectl-ate` (`go install ./cmd/kubectl-ate`).
5. Builds, pushes, and digest-pins `mj-exec-daemon` (`localhost:5001/<template>:dev`).
6. Verifies `svc/api:443` and `svc/atenet-router` (`:443` and `:8444`), then registers the atespace (`mj-default`) and `ActorTemplate` (`mj-harness-sandbox`, `SNAPSHOT_FIDELITY_ROOTFS`) through `SUBSTRATE_ATE_API_URL`.

### External Connect / gRPC-JSON Bridge Prerequisite

Pinned upstream `ate-api-server` exposes **native gRPC** on `svc/api:443` inside namespace `ate-system`, whereas MJ's `HttpSubstrateControlClient`, `SubstrateCodeExecutionBackend`, `SubstrateChromeContainerRunner`, and `setup-substrate-kind.sh` speak **Connect / gRPC-JSON over HTTP** (`POST /substrate.ateapi.v1.Control/<Method>` with `Content-Type: application/json`).

Before step 7 of `setup-substrate-kind.sh` (or before running MJAPI against the cluster):

1. Forward the upstream Kubernetes services:
   ```bash
   kubectl --context kind-mj-substrate-test -n ate-system port-forward svc/api 8443:443 &
   kubectl --context kind-mj-substrate-test -n ate-system port-forward svc/atenet-router 8440:443 8444:8444 &
   ```
2. Run a gRPC-to-Connect/JSON HTTP bridge (for example Envoy with `grpc_json_transcoder` or a Connect/gRPC-gateway bridge) exposing `GET /healthz` and `POST /substrate.ateapi.v1.Control/*` on `SUBSTRATE_ATE_API_URL` (default `http://127.0.0.1:8080`), forwarding to `svc/api:443`.
3. Export MJ's connection variables:
   ```bash
   export SUBSTRATE_ATESPACE=mj-default
   export SUBSTRATE_ACTOR_TEMPLATE=mj-harness-sandbox
   export SUBSTRATE_ATE_API_URL=http://127.0.0.1:8080
   export SUBSTRATE_ATE_ROUTER_URL=https://127.0.0.1:8440
   ```

### Multi-Node Local Topology (Isolated Colima Apple `vz`)

When testing cross-node wake and eviction locally on macOS without disturbing an existing Docker Desktop workload, run a 3-node `kind` cluster inside a dedicated Colima Apple `vz` VM (`colima start --profile substrate --cpu 6 --memory 14 --disk 50 --vm-type vz`). Label worker nodes (`mj.substrate/node-role=worker`) and deploy `mj-gvisor-pool` with 2 replicas so actors naturally balance across `worker-1` and `worker-2`, while `atelet` runs with `--snapshot-upload-delay=15s --snapshot-detach-delay=45s` against `rustfs`.

---

## 7. Verified Multi-Node Benchmark Summary

All numbers below come from a live **3-node Kubernetes `v1.37.0` (`kind`) cluster** inside an isolated 14 GiB Apple `vz` Colima VM (`1 control-plane + 2 worker nodes`, `mj-gvisor-pool` 2 replicas balanced 1+1, `SNAPSHOT_FIDELITY_ROOTFS`, `gVisor` `runsc`, `rustfs`, `atenet-egress`, `ate-idp-server`, `k8s-credential-provider`). The benchmark used Chief of Staff actors (`cos-alice`, `cos-bob`, `cos-carol`) as one representative example of persistent agent instances; the same lifecycle applies to any MJ agent.

### Cluster Footprint

| State | Total VM RAM | Node Breakdown |
|---|---:|---|
| Idle / steady-state | **2.03 GiB** | `worker-1` 471 MiB, `worker-2` 809 MiB, `control-plane` 733 MiB, `kind-registry` 19 MiB |
| Active (3 persistent agent actors) | **2.63 GiB** | 11+ GiB headroom remaining inside the 14 GiB VM |

### Initial Placement & Latency (`SNAPSHOT_FIDELITY_ROOTFS`)

| Actor | Initial Node | Cold Create + Boot | Warm Exec (median / samples) | Persisted State |
|---|---|---:|---:|---|
| `cos-alice` | `worker-1` | `1,143 ms` | `8 ms` (`[9, 8, 8] ms`) | 2 MD docs, JSON report, SQLite DB (5 tasks, 3 decisions), Python script + JSON output |
| `cos-bob` | `worker-2` | `1,044 ms` | `10 ms` (`[10, 9, 12] ms`) | Same structure (unique per-actor data) |
| `cos-carol` | `worker-1` | `1,035 ms` | `11 ms` (`[11, 10, 12] ms`) | Same structure (unique per-actor data) |
| `cos-alice-browser` | `worker-1` | `1,639 ms` | CDP | Headless `Chrome/156.0.8078.159`, session cookie + `localStorage` entry |

### Two-Stage Automated TTL Wind-Down (`warmIdleTtlSeconds=30`, `upload=15s`, `detach=45s`)

| Elapsed Time | Stage | Observed Evidence |
|---|---|---|
| `t = +0.0 s` | Idle started | All 3 actors warm in RAM on `worker-1` and `worker-2`. |
| `t = +15.2 s` | Midpoint check | All 3 still `ACTOR_STATE_RUNNING` (warm idle window honored). |
| `t = +30.4 s` | Idle reaper async suspend | `SuspendActor --mode async` (`96 ms`, `74 ms`, `67 ms` RPC); actors enter `ACTOR_STATE_SUSPENDED`, `durableState = PENDING`. |
| `t = +45.4 s` (`+15.0 s` post-suspend) | `atelet` auto-upload | Background upload to `rustfs` finishes in **`15.9–22.5 ms`**; `durableState = COMPLETED`. |
| `t = +75.4 s` (`+45.0 s` post-suspend) | `atelet` auto-detach / eviction | Local snapshots evicted (`<0.5 ms`); `assignedNode` and locality become empty. Total durable footprint: **`236 KB`** zstd across all 3 actors + golden tag `mj-cos-rootfs`. |

### Post-Eviction Wake & Bidirectional Cross-Node Resume

Every wake below happened **after full `atelet` auto-detach**, pulling the `ROOTFS` snapshot fresh over the cluster network from `rustfs` (source nodes cordoned & drained for cross-node wakes):

| Scenario | Actor | Path | `ResumeActor` RPC | Total Wake-to-Exec | Integrity Verification |
|---|---|---|---:|---:|---|
| Same-node cold wake | `cos-carol` | `worker-1 → worker-1` | `90 ms` | **`726 ms`** | **6/6** SHA-256 + SQLite digest match |
| Cross-node wake #1 | `cos-alice` | `worker-1 → worker-2` | `128 ms` | **`786 ms`** | **6/6** SHA-256 + SQLite digest match |
| Cross-node wake #2 | `cos-bob` | `worker-2 → worker-1` | `112 ms` | **`761 ms`** | **6/6** SHA-256 + SQLite digest match |
| Chromium 156 cross-node wake | `cos-alice-browser` | `worker-1 → worker-2` | `3,017 ms` | **`3,857 ms`** | Cookie + `localStorage` **100% intact** (CDP verified) |

### Security & Isolation Matrix (Inside `cos-alice`)

| Check | Result |
|---|---|
| Allowlisted HTTPS (`https://example.com`, MITM CA trusted) | `HTTP 200` (**PASS**) |
| Non-allowlisted HTTPS (`https://iana.org`) | `curl EXIT=6` / `NXDOMAIN` (**BLOCKED**) |
| Private LAN RFC1918 (2 endpoints), Cloud IMDS (`169.254.169.254`), Tailscale CGNAT (2 host IPs), K8s API ClusterIP (`10.96.0.1:443`), Control-Plane Node IP (`:6443`) | **7/7 blocked** (`403 egress denied` / `EXIT=7` / `EXIT=35`) |
| Cross-actor FS, PID, and network isolation (`cos-alice` vs `cos-bob` / `cos-carol`) | Zero foreign files, isolated PID namespace (`1 mj-exec-daemon`), cross-worker IP `403 egress denied` (**PASS**) |
| Zero secrets in pod (`env` and `/proc/1/environ`) | Only `ate-placeholder`; wire secret swap verified on echo service (**PASS**) |
| Real `actorJwt` (`ate-idp-server`) | Valid `ES256` JWT verified against JWKS (`sub=actor/mj-default/cos-alice`, `aud=https://mj-mcp.local`) (**PASS**) |
| Host safety (`gVisor` `runsc`) | `Linux actor 4.19.0-gvisor`, `mount -t tmpfs` blocked, `/Users` & `/host` absent (**PASS**) |

---

## 8. Troubleshooting & Observability

### Common Failure Modes

| Symptom / Error | Root Cause | Resolution |
|---|---|---|
| `Connect/gRPC-JSON HTTP bridge is not reachable at <url>/healthz` | `SUBSTRATE_ATE_API_URL` is pointing directly at upstream native gRPC (`svc/api:443`) or the bridge is stopped. | Start a gRPC-to-Connect/JSON bridge fronting `svc/api:443` and verify `GET /healthz` returns `200`. |
| `ActorTemplate ... omits snapshotConfig.preferredFidelity` or `conflicts with requested preferredFidelity` | Template omitted `preferredFidelity` (which defaults to `SNAPSHOT_FIDELITY_MEMORY` upstream) or uses a different fidelity than requested (default `'DISK'` → `SNAPSHOT_FIDELITY_ROOTFS`). | Recreate the template with explicit `snapshotConfig.preferredFidelity: "SNAPSHOT_FIDELITY_ROOTFS"` (or match `preferredFidelity` in options). |
| `Substrate Control.<Method> failed (409 ...)` or `412` / `FAILED_PRECONDITION` | Conditional `uid` + `version` precondition rejected because another owner replaced, resumed, or mutated the actor. | Normal safety fence during reconciliation; `ReconcilePendingCleanups()` clears obsolete records automatically. Check `ReclaimAbandonedCheckpoint` if an actor moved into `ACTOR_STATE_DELETING`. |
| `Substrate actor ... is still in ACTOR_STATE_DELETING; retry reclamation before deleting tag` | A partial remote deletion left the actor in `ACTOR_STATE_DELETING` owned by another attempt or prior run. | Retry `ReclaimAbandonedCheckpoint` after the remote deletion completes; the provider deliberately preserves the snapshot tag until deletion finishes. |
| Pending cleanup stays in `GetPendingCleanups()` after `ReconcilePendingCleanups()` | Either `SubstrateRecoveryLedger.IsProvisioning()` is true (unconfirmed concurrent provision in flight), `HasActiveOwner()` hasn't fired yet, or authoritative `uid` + `version` are missing on a non-running ephemeral actor. | Wait for the in-flight provision to complete or fail, then rerun `ReconcilePendingCleanups()`. Recovering the actor clears the entry via `RecordRecovery`. |
| `401` (`invalid_token`) or `403` (`actor_run_inactive`) on `MCPServer` | Invalid/expired `actorJwt`, JWKS mismatch, or the bound MJ agent run is no longer in `'Running'` status. | Check `SUBSTRATE_ACTOR_JWT_ISSUER`, `SUBSTRATE_IDP_JWKS_URI`, `Audience`, and `ClearKeyCache()` after key rotation. Confirm the run status in `SubstrateActorRegistry`. |
| `Substrate router CONNECT tunnel rejected: ...` | `atenet-router` `:8444` rejected mTLS cert, SPIFFE ID, or outer `CONNECT` authority. | Verify `SUBSTRATE_ROUTER_CA_CERT`, `SUBSTRATE_ROUTER_CLIENT_CERT`, `SUBSTRATE_ROUTER_CLIENT_KEY`, `SUBSTRATE_ROUTER_SERVERNAME`, and `actorDnsSuffix`. |
| `Ephemeral Agent Substrate code execution requires ateApiBaseUrl` | Calling `SubstrateCodeExecutionBackend.Execute` without `statefulSessionId` in router-only mode. | Set `SUBSTRATE_ATE_API_URL` or pass a pre-provisioned `statefulSessionId`. |
| `Substrate exec transport error: stream ended without a valid final terminal exit frame` | Connection dropped mid-stream or daemon crashed before emitting `{"type":"exit","code":<int>}`. | Inspect `mj-exec-daemon` logs, check `atenet-router` timeout settings, and confirm actor was not evicted or killed by OOM. |
| `SubstrateSandboxProvider coordinationMode='distributed' requires a workspaceCoordinator implementation.` | Multi-host mode selected without passing `workspaceCoordinator`. | Supply an `ISubstrateWorkspaceCoordinator` implementation or use single-host mode with isolated per-host actors. |

### Key Log Messages

- **Lifecycle ready:** `Substrate actor ready: <atespace>/<actor> (scope=..., fork=..., resume=..., coldMs=..., resumeMs=...)`
- **Warm-idle keep-alive:** `Substrate actor kept warm for <ttl>s (<outcome>): <atespace>/<actor>`
- **Immediate finalize:** `Substrate actor deleted|reverted|suspended (<outcome>): <atespace>/<actor>`
- **Stale finalize ignored:** `Skipping Substrate finalize for stale/non-owning handle <atespace>/<actor> (run=...)`
- **Compensation failure:** `Compensating DeleteActor failed for <atespace>/<actor> after provisioning error: ...`
- **Idle suspend failure:** `Warm-idle suspend failed for <atespace>/<actor>: ...`
- **Credential grant:** `MJSubstrateCredentialProvider: granted <credentialId>/<fieldKey> to <atespace>/<actor> (run=...)`
- **Code execution:** `SubstrateCodeExecutionBackend: executed <language> on <atespace>/<actor> (success=..., elapsed=...ms)`

---

## 9. Related Guides & Test Coverage

### Upstream Attribution & Resources

MemberJunction's integration builds on open-source Agent Substrate and gVisor, originally created by Google and donated to the CNCF:

- **[`agent-substrate/substrate`](https://github.com/agent-substrate/substrate)** — Core runtime, control plane, `atelet`, and architecture docs (CNCF Sandbox project).
- **[Official Agent Substrate Site (`ate.dev`)](https://ate.dev)** — Project overview and documentation.
- **[Google Open Source Blog — Sandboxing Untrusted AI Agents at Scale](https://opensource.googleblog.com/2026/11/sandboxing-untrusted-ai-agents-at-scale.html)** — Announcement of Google's donation of Agent Substrate and gVisor to the CNCF.
- **[Google Cloud Blog — Scaling Agent Substrate on GKE](https://cloud.google.com/blog/products/containers-kubernetes/agent-substrate-available-on-gke)** — Background on GKE scale, snapshot streaming, and sub-second resumes.
- **[`GoogleCloudPlatform/agent-substrate-demos`](https://github.com/GoogleCloudPlatform/agent-substrate-demos)** — Reference architectures and demos.
- **[`google/gvisor`](https://github.com/google/gvisor)** — Application kernel (`runsc`) providing VM-grade sandbox isolation.

### Related Guides

- **[External Agent Harness Guide](AGENT_HARNESS_GUIDE.md)** — `HarnessAgentBase`, adapters, Loop-protocol turns, and `AIPromptRun` accounting.
- **[Remote Browser Channel Guide](REMOTE_BROWSER_GUIDE.md)** — CDP channel abstraction, goal-driven control, and adding browser backends.
- **Agent Computer Egress Governance** — `guides/AGENT_COMPUTER_EGRESS_GOVERNANCE_GUIDE.md` *(companion PR `#8025`)*.

### Test Suites

| Layer | Suite Path | Coverage |
|---|---|---|
| Sandbox provider & registry | `packages/AI/AgentHarness/src/__tests__/SubstrateSandboxProvider.test.ts` (46 tests) | Naming, leases, idle timers, egress rule compilation, template fidelity enforcement, conditional preconditions |
| Lifecycle, hibernation & forking | `packages/AI/AgentHarness/src/__tests__/SubstrateLifecycleAndForking.test.ts` (31 tests) | Hibernation checkpoints, deferred tag reclamation, `ACTOR_STATE_DELETING` retries, `SubstrateRecoveryLedger`, forks & tag refs |
| Credential provider | `packages/AI/AgentHarness/src/__tests__/SubstrateCredentialProvider.test.ts` (6 tests) | mTLS SPIFFE pinning, URI/SPIFFE parsing, active-run attestation, fail-closed policy enforcement |
| Workload daemon (Go) | `packages/AI/AgentHarness/docker/substrate-harness-workload/main_test.go` (3 tests) | `/v1/exec` NDJSON streaming, CA bundle forwarding, `/v1/files` containment |
| Code execution backend | `packages/Actions/CodeExecution/src/__tests__/SubstrateCodeExecutionBackend.test.ts` (26 tests) | Disjoint namespaces, deadline/abort, router-404 reprovision, cleanup reconciliation, blank session rejection |
| Limits & worker env isolation | `packages/Actions/CodeExecution/src/__tests__/limits.test.ts` (7 tests), `worker-env-isolation.test.ts` (2 tests) | `CODE_EXECUTION_LIMITS` clamping, `BuildWorkerEnvironment` allowlist, infinite-loop/OOM recovery |
| Python kernel (Python) | `packages/Actions/CodeExecution/docker/python-sandbox/test_server.py` (8 tests, wrapped by `python-sandbox-server.test.ts`) | Serialized execution, stream restoration, server-side deadlines, `RLIMIT_AS`, strict JSON |
| Governed code bridge | `packages/Actions/CoreActions/src/__tests__/execute-code-bridge.test.ts` (5 tests) | `enableBridge`, `ContextUser`, `allowedActions`/`allowedEntities`, `maxBridgeCalls` |
| Remote browser runner | `packages/AI/RemoteBrowser/Providers/SelfHost/src/__tests__/substrate-chrome-container-runner.test.ts` (9 tests) | `router-proxy` / `gateway-path`, `CONNECT` tunnel + `Host` rewrite, mTLS, `suspendOnRelease`, idle TTL |
| MCP client | `packages/AI/MCPClient/src/__tests__/MCPClientManager.substrateActorTarget.test.ts` (4 tests) | `ate-target-actor` header injection and reconnect on target switch |
| MCP server JWT verifier | `packages/AI/MCPServer/src/__tests__/SubstrateActorJwtVerifier.test.ts` (3 tests) | `ES256`/`RS256` JWKS verification, key rotation refresh, `403 actor_run_inactive` |
| Live red-team & E2E | `packages/AI/AgentHarness/src/__tests__/e2e/SandboxRedTeam.e2e.test.ts` (`RUN_SANDBOX_REDTEAM=1`, `SUBSTRATE_LIVE=1`), `scripts/dev/run-substrate-redteam.mjs` | RT-01–RT-08 isolation checks, gVisor escape probes, durable rootfs survival, 5x suspend/resume benchmarks |
