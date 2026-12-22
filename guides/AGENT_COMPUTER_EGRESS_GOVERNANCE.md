# Agent Computer Egress Governance & Swarm-Collusion Guard

> **Status:** Implemented (`@memberjunction/ai-core-plus`, `@memberjunction/ai-agent-harness`, and Unified Admin App in `@memberjunction/ng-dashboards`)
> **Operator Configuration Guide (with screenshots):** [`AGENT_COMPUTER_EGRESS_GOVERNANCE_GUIDE.md`](AGENT_COMPUTER_EGRESS_GOVERNANCE_GUIDE.md)
> **Admin UI Location:** **Admin** (`MJ#7852`) → **System & Dev** → **Governance & Schema** → **Agent Egress & Safety** (`AdminEgressGovernanceResource`)

---

## 1. Threat Model & Design Goals

Giving AI agents durable, stateful sandboxes ("Agent Computers" running on Agent Substrate `#7311–#7318`) unlocks high-leverage autonomous work — researching the web, pulling packages, inspecting PRs, and updating enterprise SaaS tools. It also introduces four concrete security risks that flat allowlists (`none`, `mcp-only`, `allowlist`) cannot address alone:

1. **Cloud & Private-Network SSRF:** Prompt-injected code attempting to reach cloud instance metadata (`169.254.169.254`, `metadata.google.internal`, `fd00:ec2::254`), RFC1918 internal networks, CGNAT/CNI ranges (`100.64.0.0/10`), host loopback (`127.0.0.1`, `::1`, `localhost`), or obfuscated forms (decimal `2852039166`, hex `0xa9fea9fe`, octal `0177.0.0.1`, IPv4-mapped IPv6 `::ffff:169.254.169.254`).
2. **Data Exfiltration Bursts:** Compromised agents abusing an allowed API or permissive research posture to upload gigabytes of sensitive workspace data or scan hundreds of newly registered domains.
3. **Unauthorized Swarm Collusion (Dead Drops & Peer Mesh):** Two or more unrelated agent computers coordinating covertly outside MemberJunction's audited agent bus — either via direct actor-to-actor mesh traffic (`*.atespace.internal`) or via an external shared dead-drop (GitHub Gist, GitHub Issue comment, webhook.site, pastebin, cloud bucket, or high-entropy DNS tunneling).
4. **Novel Ambiguous Egress:** First-seen external domains receiving structured `POST`/`PUT` payloads that pass syntactic allowlists yet exhibit exfiltration intent.

The **Agent Computer Egress Governance & Swarm-Collusion Guard** layers four deterministic and AI-assisted defenses directly on top of Agent Substrate's `atenet-egress` proxy (`CompileSubstrateEgressRules`):

```mermaid
flowchart LR
    A["5-Tier Policy Hierarchy\n(Org Ceiling → Org Default → Agent → User → User×Agent)"] --> B["ResolveEffectiveEgressPolicy()\n(Immutable Ceiling Clamping)"]
    B --> C["CompileHierarchicalEgressRules()\n(atenet-egress + Deny + Hard CIDR Block)"]
    C --> D["EgressQuotaTracker\n(Sliding Windows + Asymmetric Upload Caps)"]
    D --> E["CrossActorCollusionDetector\n(Fleet Dead-Drop Graph + No-Direct-Mesh)"]
    E --> F["EgressDecisionAuditor\n(Out-of-Band Small Model, Fail-Closed)"]
    F --> G["Verdict\nallow | throttle_429 | quarantine_egress | suspend_actor_and_page_human"]
```

---

## 2. Hierarchical Policy Resolution (5 Tiers)

Policies resolve across five tiers from broadest authority to most specific scope:

| Rank | Tier ID | Scope | Mutability & Precedence |
|---|---|---|---|
| 1 | `org-ceiling` | **Org Ceiling** | **Immutable upper bound.** Hard denies, banned categories, `BlockRawIpLiterals`, collusion mandate, and maximum quota caps can **never** be relaxed by any lower tier. |
| 2 | `org-default` | **Org Default** | Baseline posture for all agents across the organization (`none`, `mcp-only`, `allowlist`, or `open`). |
| 3 | `agent` | **Agent Policy** | Per-agent categories, wildcards, and quotas (e.g., Chief of Staff vs. Software Engineering Agent). |
| 4 | `user` | **User Override** | Per-user or operator-role adjustments. |
| 5 | `user-agent` | **User × Agent Grant** | Most-specific scoped grant (e.g., *Alex Rivera × Chief of Staff* accessing `api.github.com`). |

### Deterministic Evaluation Precedence

For every outbound target URL or hostname, `EvaluateEgressDestination` executes strictly in this order:

1. **Canonical Hostname & IP Normalization (`NormalizeEgressHostname`)** — strips scheme, ports, brackets, and trailing dots; normalizes Unicode domains to ASCII punycode; decodes obfuscated decimal/hex/octal IPv4 and expands IPv6 + IPv4-mapped IPv6 (`::ffff:0:0/96`). Empty or malformed targets fail closed (`deny`).
2. **Org Ceiling Hard-Deny Invariants (`IsOrgCeilingHardBlockedTarget`)** — unconditionally blocks:
   - Cloud IMDS: `169.254.169.254`, `169.254.0.0/16`, `fd00:ec2::254`, `metadata.google.internal`, `metadata.goog`, `metadata.azure.com`
   - RFC1918 Private Networks: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`
   - CGNAT / Overlay CNI: `100.64.0.0/10`
   - Loopback & Unspecified: `127.0.0.0/8`, `0.0.0.0/8`, `::1`, `::`, `localhost`, `*.localhost`
   - IPv6 Link-Local, ULA & IPv4-Mapped: `fe80::/10`, `fc00::/7`, `::ffff:0:0/96`
   - Direct Actor Mesh: `*.atespace.internal`, `*.actor.internal`, `*.substrate.local`, `*.sandbox.internal`
   - Optional Raw Public IP Literals (`BlockRawIpLiterals: true` by default at Org Ceiling)
3. **Org Ceiling Banned Categories & Explicit Deny Rules** — blocks tunneling proxies (`*.ngrok-free.app`, `*.trycloudflare.com`, `*.loca.lt`), paste bins & ephemeral webhooks (`pastebin.com`, `webhook.site`, `gist.github.com`), anonymous file dropboxes (`transfer.sh`, `file.io`), crypto mining pools, and custom Org Ceiling denies (e.g. `*.onion`).
4. **Non-Ceiling Tiers (Most-Specific Wins)** — evaluates `user-agent` → `user` → `agent` → `org-default`. Within the **same tier**, explicit `deny` always beats `allow`.
5. **Base Network Posture Fallback** — `none` denies all; `mcp-only` and `allowlist` default-deny unmatched hosts; `open` permits unmatched public hostnames that cleared all Org Ceiling checks and explicit denies.

Every lower-tier attempt to enable a banned category, allow a ceiling-blocked IP/domain, raise a quota above ceiling caps, disable raw-IP blocking, or turn off collusion detection is recorded in `EffectiveEgressPolicy.CeilingEnforcements` for full auditability.

---

## 3. Category Presets & Wildcard Rules

Ten built-in category presets (`EGRESS_CATEGORY_PRESETS`) keep policies readable and maintainable:

- **Allow Presets:** `dev-packages` (read-only registries: npm, PyPI, Cargo, Go, NuGet, Maven), `github` (code hosting & API; `gist.github.com` excluded), `docs-reference`, `research-web`, `saas-productivity`, `cloud-sdks`.
- **High-Risk Deny Presets (Org-Banned by default):** `tunneling-proxy`, `paste-bins`, `file-sharing-anon`, `crypto-mining`.

Wildcard matching (`MatchesEgressPattern`) enforces strict DNS label boundaries:
- Only a single leading `*.` wildcard over at least two DNS labels is valid (`*.github.com`).
- `*.github.com` matches `api.github.com` and `a.b.github.com`, **never** `evilgithub.com`, **never** `github.com.evil.com`, and **never** bare `github.com`.

`CompileHierarchicalEgressRules` expands active categories and surviving wildcards on top of `#7312`'s `CompileSubstrateEgressRules`, preserving `none`/`mcp-only`/`allowlist`/`open` behavior, `actorJwt` header replacement for MJ MCPServer, and out-of-band `atenet-egress` credential injection (stripping any injection rule aimed at a blocked target).

---

## 4. Per-Actor Quotas & Non-Destructive Circuit Breakers

`EgressQuotaTracker` and `EvaluateEgressQuota` enforce sliding-window limits per actor:

| Dimension | Window | Default | Breach Behavior |
|---|---|---|---|
| `RequestsPerMinute` | 60 seconds | `60 req/min` | Soft → `throttle_429` (`HTTP 429` + `Retry-After`) |
| `RequestsPerDay` | 24 hours | `5,000 req/day` | Hard → `quarantine_egress` |
| `MaxUploadBytesPerRequest` | Per request | `5 MiB` | Hard → `quarantine_egress` (stops burst exfil) |
| `MaxUploadBytesPerHour` | 1 hour | `25 MiB/hr` | Hard → `quarantine_egress` (strictly tighter than download) |
| `MaxDownloadBytesPerHour` | 1 hour | `500 MiB/hr` | Soft → `throttle_429` |
| `MaxUniqueNewDomainsPerHour` | 1 hour | `30 domains/hr` | Hard → `quarantine_egress` (stops recon / DGA) |
| `MaxConcurrentConnections` | Live gauge | `16 sockets` | Soft → `throttle_429` |

**Non-Destructive Quarantine (`quarantine_egress`):** Engaging the circuit breaker freezes outbound network traffic immediately while **preserving the actor's disk, workspace files, and snapshot state** (`ComputerStatePreserved: true`). An operator inspects telemetry and calls `ReleaseQuarantine(actorId, operatorId, reason)` to resume cleanly once verified.

---

## 5. Cross-Actor Dead-Drop & Swarm-Collusion Detector

`CrossActorCollusionDetector` maintains a fleet-wide sliding-window correlation graph over `(ActorId, DestinationHost, UrlPathPrefix, Method, TimestampMs, PayloadDigest, AuthorizedGroupId)`:

1. **External Dead-Drop Detection:** Flags `>= MinDistinctActors` (default `2`) unrelated actors where at least one writes (`POST`/`PUT`/`PATCH`/`DELETE`) and another reads (`GET`/`HEAD`) — or two actors write — the same normalized `(host, pathPrefix)` within `WindowMs` (default 15 minutes). Escalates severity to `critical` on known dead-drop hosts (GitHub Gist, GitHub Issues/Comments, webhook.site, pastebin, cloud object buckets) or matching `PayloadDigest`.
2. **Payload-Digest Relay Detection:** Flags identical payload digests written by one actor and read by an unrelated actor even across differing URL paths.
3. **DNS-Tunneling Rendezvous Detection:** Flags high-entropy/long subdomain labels (`>= 36` chars) shared across unrelated actors on the same base domain.
4. **Zero False Positives by Design:**
   - Read-only traffic to trusted shared registries (`registry.npmjs.org`, `pypi.org`, `crates.io`, `proxy.golang.org`, etc.) never triggers dead-drop alerts.
   - Same-actor read-your-own-write and expired out-of-window events never trigger alerts.
   - Explicitly authorized same-group collaborations (`AuthorizedGroupId`) are respected when `IgnoreSameAuthorizedGroup: true`.
5. **No-Direct-Actor-Mesh Invariant (Immutable):** Any attempt by an actor to contact a peer directly (`*.atespace.internal`, `*.actor.internal`, `*.substrate.local`, or RFC1918 peer IP) raises an immediate `critical` `direct-actor-mesh-violation` alert recommending `suspend_actor_and_page_human`. All legitimate multi-agent collaboration goes through MemberJunction's audited agent bus.

---

## 6. Out-of-Band Small Decision-Model Auditor

`EgressDecisionAuditor` defines the sidecar/collector contract (`IEgressAuditModelClient`) for optional semantic egress inspection:

- **Strictly Out-of-Band:** Runs in the host telemetry collector / sidecar — **never** inside the agent sandbox, so a compromised agent cannot inspect, spoof, or tamper with the auditor.
- **Operating Modes:**
  - `off` — deterministic policy + quotas + collusion only (zero LLM calls).
  - `async-stream` — non-blocking batched flow scoring (`MaxFlowsPerBatch`).
  - `inline-risky-post` — synchronous pre-egress scoring only on risky methods (`POST`, `PUT`, `PATCH`, `DELETE`) or first-seen domains; benign `GET`s to previously seen domains bypass inline blocking.
- **Prompt-Safe Sanitization (`SanitizeEgressFlowForAudit`):** Strips `Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, Bearer/JWT strings (`eyJ...`), AWS keys (`AKIA...`), GitHub PATs (`ghp_...`/`github_pat_...`), provider keys (`sk-...`), and sensitive query parameters (`token`, `key`, `secret`, `sig`, `password`, `access_token`). Strips control characters, bounds all field lengths, and wraps telemetry inside an explicit `UNTRUSTED DATA` JSON envelope.
- **Strict Verdicts & Fail-Closed Guarantee:** Accepts ONLY `allow | throttle | quarantine_egress | suspend_actor_and_page_human`. Malformed JSON, unknown verdicts, upstream errors, or timeouts exceeding `TimeoutMs` enforce `FailClosedVerdict` (default `quarantine_egress`) when `FailClosedOnError: true`.

---

## 7. Persistence & Future Schema Path

Policy bundles serialize via `SerializeEgressGovernanceBundle` / `ParseEgressGovernanceBundle` (`SchemaVersion: 'mj-egress-governance/v1'`) and persist today through MemberJunction's existing `MJ: User Settings` (`EGRESS_GOVERNANCE_SETTINGS_KEY = 'mj.admin.agent-egress-governance.v1'`) via `UserInfoEngine.Instance` — requiring **zero database migrations** in this slice. The pluggable `IEgressPolicyStore` interface allows a future additive migration to back org/agent/user policy tiers with dedicated MJ entities without changing the resolver, compiler, or Admin UI panel.

---

## 8. Package Map

| Package | Responsibility |
|---|---|
| `@memberjunction/ai-core-plus` (`src/egress-governance/`) | Browser- & server-safe 5-tier schema, Org Ceiling invariants, IPv4/IPv6/IDNA normalizer, `ResolveEffectiveEgressPolicy`, `EvaluateEgressDestination`, category presets, turnkey profiles, and `IEgressPolicyStore`. |
| `@memberjunction/ai-agent-harness` (`src/egress/`) | `CompileHierarchicalEgressRules` (on top of `CompileSubstrateEgressRules`), `SubstrateSandboxProvider` `EgressGovernance` hook, `EgressQuotaTracker`, `CrossActorCollusionDetector`, `EgressDecisionAuditor`, and `EgressGovernanceRuntime`. |
| `@memberjunction/ng-dashboards` (`src/AdminEgressGovernance/`) | Composable `<mj-admin-egress-governance-panel>` + `AdminEgressGovernanceResourceComponent` integrated into `AdminSystemDevComponent` (`Admin -> System & Dev -> Agent Egress & Safety`). |
