# Agent Computer Egress Governance & Swarm-Collusion Guard — Operator Configuration Guide

> **Where to find this panel:** Open the **Unified Admin App** (`MJ#7852`) → **System & Dev** → **Governance & Schema** → **Agent Egress & Safety** (`AdminEgressGovernanceResource`).
> **Architecture & Threat Model Reference:** [`AGENT_COMPUTER_EGRESS_GOVERNANCE.md`](AGENT_COMPUTER_EGRESS_GOVERNANCE.md)

This guide walks platform administrators and security engineers through configuring hierarchical outbound network governance, asymmetric upload quotas, cross-actor dead-drop collusion detection, and the out-of-band small decision-model auditor for MemberJunction **Agent Computers** (Agent Substrate sandboxes).

---

## 1. Where It Lives in MemberJunction Explorer (Left-Rail Navigation)

Open the **Admin** application from the top app switcher, select the **System & Dev** top-nav workspace, and choose **Agent Egress & Safety** inside the **Governance & Schema** group of the left navigation rail (`<mj-left-nav>`), right next to **Execution Limits** and **Metadata Overrides**:

![MemberJunction Explorer — Admin → System & Dev → Governance & Schema → Agent Egress & Safety](images/egress-governance/00-admin-app-location-overview.png)

### How the Navigation & Sub-Views Fit Together

- **Outer Admin Shell (`AdminSystemDevComponent` / `<mj-left-nav>`):** The collapsible accordion left rail ties together **Health & Telemetry** (*Health & Probes*, *Runtime Telemetry & OTEL*, *Share Layer & Privacy*, *SQL Logging*), **Governance & Schema** (*Execution Limits*, ***Agent Egress & Safety***, *Metadata Overrides*, *Database Designer*), and **Developer Tools** (*GraphQL Console*, *Event Monitor*, *Settings Explorer*, *Runtime Inspector*). Deep links use `?section=agent-egress-governance`.
- **Single Page with 5 In-Page Views (not separate dashboards):** Inside **Agent Egress & Safety**, the five pill tabs (**Policy Hierarchy**, **Categories & Rules**, **Quotas & Breakers**, **Collusion & Auditor**, and **Live Simulator**) are views of one composable component (`<mj-admin-egress-governance-panel>`). The cropped close-ups in Section 2 walk through each tab (with two scenarios shown on the Live Simulator tab).
- **Composable by Design:** Because `<mj-admin-egress-governance-panel>` is self-contained and wrapped by `<mj-page-header-interior>`, it embeds cleanly in `AdminSystemDevComponent` and can be moved between Admin containers with zero rework.
- **Persistence via `UserInfoEngine.Instance` (`MJ: User Settings`):** Both the 5-tier policy bundle (`mj.admin.agent-egress-governance.v1`) and all per-user UI preferences (`mj.admin.agent-egress-governance.ui-prefs.v1` — active tab, selected tier, rule search query, alert severity filter, invariants collapse state, explainer URL, and simulator inputs) persist via `UserInfoEngine.Instance` — never `localStorage` or `sessionStorage`. Click **Save Policy** to commit policy edits or **Discard** to revert.
- **Safety Boundary:** AI assistant tools exposed by this Admin surface are strictly read-only/navigational (`SwitchEgressGovernanceTab`). Policy saves, recipe changes, and ceiling edits always require explicit human action in the UI.

---

## 2. Step-by-Step Tour of the Panel

### 2.1 Policy Hierarchy & Effective-Policy Explainer

Select **Policy Hierarchy** to inspect and edit the 5-tier inheritance chain (`Org Ceiling → Org Default → Agent Policy → User Override → User × Agent Grant`):

![Policy Hierarchy and Effective-Policy Explainer](images/egress-governance/01-policy-hierarchy-explainer.png)

1. **Tier 1 (`Org Ceiling`) is locked as the immutable authority floor.** Lower tiers can narrow access or grant non-conflicting domains, but can **never** disable Org Ceiling hard denies, re-enable banned categories, or raise quotas above ceiling caps.
2. **Click any tier card** to edit its scope label, base network posture (`none`, `mcp-only`, `allowlist`, `open`), rules, and quotas.
3. **Use the Effective-Policy Explainer** on the right to answer *"Why is `api.github.com` allowed (or denied) for Alex Rivera × Chief of Staff?"* with a step-by-step normalization and tier-matching trace.
4. Any lower-tier override rejected or clamped by Org Ceiling appears immediately in the **Org Ceiling Clamps & Blocks** audit box.

---

### 2.2 Categories, Hard-Deny Invariants & Wildcard Rules

Select **Categories & Rules** to manage immutable SSRF locks, category presets, and custom wildcard allow/deny rules:

![Categories, Org Ceiling Hard-Deny Invariants, and Wildcard Rules](images/egress-governance/02-categories-wildcard-rules.png)

- **Org Ceiling Hard-Deny Invariants (top band):** Cloud IMDS (`169.254.169.254`, `169.254.0.0/16`, `fd00:ec2::254`, `metadata.google.internal`), RFC1918 private networks (`10/8`, `172.16/12`, `192.168/16`), CGNAT (`100.64.0.0/10`), Loopback/Localhost (`127/8`, `::1`, `localhost`), IPv6 private & IPv4-mapped smuggling (`::ffff:0:0/96`), and Direct Actor Mesh (`*.atespace.internal`) are **permanently locked** across all tiers. **Raw Public IP Literals** can be toggled only when **Org Ceiling** is selected (locked ON by default).
- **Allow Category Presets (left):** Toggle curated domain bundles (`dev-packages`, `github`, `docs-reference`, `research-web`, `saas-productivity`, `cloud-sdks`) per tier. Read-only package registries are clearly badged so they stay exempt from read-only collusion false positives.
- **High-Risk Banned Categories (right):** Tunneling proxies (`*.ngrok-free.app`, `*.trycloudflare.com`), paste bins & ephemeral webhooks (`pastebin.com`, `webhook.site`, `gist.github.com`), anonymous file dropboxes (`transfer.sh`, `file.io`), and crypto mining pools are banned by default at Org Ceiling.
- **Wildcard Rule Editor (bottom):** Add exact hostnames (`api.stripe.com`) or leading-label wildcards (`*.github.com`). Full URLs and mid-label wildcards are rejected inline before saving. Precedence is strictly deterministic:
  `Org Ceiling Hard Denies > Org Ceiling Deny > Most-Specific Tier Deny > Most-Specific Tier Allow > Base Policy`.

---

### 2.3 Per-Actor Quotas & Upload Circuit Breakers

Select **Quotas & Breakers** to tune sliding-window traffic limits per actor:

![Per-Actor Quotas and Upload Circuit Breakers](images/egress-governance/03-quotas-circuit-breakers.png)

- **Asymmetric Upload Exfiltration Protection:** Keep **Upload Cap / Hour** and **Single-Request Upload Burst** dramatically stricter than **Download Cap / Hour** (for example, `20 MiB/hr` upload and `3 MiB/req` burst vs `750 MiB/hr` download). Legitimate package installs and research fetches pass smoothly while sudden bulk uploads trip the breaker immediately.
- **Unique New Domains / Hour:** Caps how many brand-new hostnames an actor can contact in a sliding hour to catch reconnaissance scans and domain-generation algorithms (DGA).
- **Non-Destructive Circuit Breaker (`quarantine_egress`):** Soft limits (`Requests / Minute`, `Download Cap / Hour`, `Concurrent Connections`) return `HTTP 429` backoff. Hard limits (`Single-Request Upload Burst`, `Upload Cap / Hour`, `Requests / Day`, `Unique New Domains / Hour`) engage **`quarantine_egress`**, suspending outbound egress immediately **without destroying the actor's disk, workspace files, or snapshot state**.
- **Org Ceiling Clamping:** Every slider displays its Org Ceiling cap underneath; any lower-tier value exceeding the ceiling is automatically clamped and tagged with a **Clamped** badge.

---

### 2.4 Swarm-Collusion Guard & Out-of-Band Decision Auditor

Select **Collusion & Auditor** to configure fleet-wide anti-collusion monitoring and optional small-model inspection:

![Cross-Actor Dead-Drop Collusion Guard and Small Decision-Model Auditor](images/egress-governance/04-collusion-guard-decision-auditor.png)

- **Cross-Actor Dead-Drop & Collusion Guard (left):**
  - Aggregates `(actorId, destinationHost, urlPathPrefix, method, timestamp, payloadDigest)` across **all** actors in the fleet.
  - Flags `≥ 2` unrelated actors writing and reading (or multi-writing) the same external endpoint within the configured correlation window (default `15` minutes).
  - **No-Direct-Actor-Mesh Invariant:** Permanently enforced — agents may only collaborate through MemberJunction's audited agent bus, never peer-to-peer.
  - **Safe Read-Only Shared Registries:** Maintain trusted public registries (`registry.npmjs.org`, `pypi.org`, `crates.io`, `proxy.golang.org`, etc.) so concurrent multi-actor builds produce zero false positives.
- **Small Decision-Model Auditor (right):**
  - Runs strictly **out-of-band** in the host telemetry sidecar — never inside the sandbox.
  - Choose **`off`** (deterministic guards only), **`async-stream`** (non-blocking background scoring), or **`inline-risky-post`** (synchronous pre-egress check on `POST`/`PUT`/`PATCH`/`DELETE` and first-seen domains while letting benign `GET`s pass without latency).
  - Enable **Fail-Closed (Recommended)** so malformed JSON, unknown verdicts, upstream model errors, or timeouts automatically enforce `quarantine_egress` (or `suspend_actor_and_page_human`).
  - Pre-model sanitization strips `Authorization`, `Cookie`, JWTs, AWS/GitHub/API keys, and sensitive query parameters before anything leaves the host.
- **Recent Alerts Table (bottom):** Displays live security signals (or a clearly badged **Sample Telemetry Preview** when running disconnected from a live Substrate cluster).

---

### 2.5 Live Policy, Quota & Swarm-Collusion Simulator

Select **Live Simulator** before saving changes to test any URL, actor, HTTP method, upload size, or multi-actor dead-drop scenario in real time:

![Live Simulator Blocking Cloud IMDS SSRF at Org Ceiling](images/egress-governance/05-live-simulator-imds-ssrf-block.png)

![Live Simulator Triggering Cross-Actor Dead-Drop Collusion Alert](images/egress-governance/06-live-simulator-collusion-alert.png)

Use the five one-click scenario pills (**Allowed: `api.github.com`**, **Blocked SSRF: `169.254.169.254`**, **Blocked Tunnel: `*.ngrok-free.app`**, **Upload Exfil Burst (8 MiB POST)**, and **Swarm Dead-Drop Alert (2 CoS Actors)**) or type any custom URL/method/size to verify policy traces before rollout.

---

## 3. Turnkey Configuration Recipes

Click any of the three **Recipe** buttons in the top-right toolbar to apply a proven baseline, then customize per agent or user:

### Recipe A — Strict Lock-Down (Regulated / Compliance Workloads)

Best for finance, healthcare, legal, or PII-handling agents that must never touch arbitrary internet hosts.

| Setting | Recommended Value |
|---|---|
| **Org Ceiling Max Posture** | `allowlist` (prevents any lower tier from switching to `open`) |
| **Org Default Posture** | `mcp-only` (LLM vendor APIs + MJ MCPServer with `actorJwt` only) |
| **Allow Categories** | `docs-reference` (optional) or none |
| **Upload Caps** | `2 MiB/hr` total · `512 KiB/req` burst |
| **Requests / Min · Day** | `20 req/min` · `1,000 req/day` · `8` unique new domains/hr |
| **Collusion Action** | `quarantine_egress` |
| **Decision Auditor** | `inline-risky-post` (`claude-haiku-4-5`, **Fail-Closed → `quarantine_egress`**) |

### Recipe B — Developer Workstation (Coding & CI Agents)

Best for autonomous software engineering agents installing packages, running tests, and interacting with GitHub/Docker.

| Setting | Recommended Value |
|---|---|
| **Org Ceiling Max Posture** | `open` with all 4 high-risk categories banned + `BlockRawIpLiterals: true` |
| **Org Default Posture** | `allowlist` |
| **Allow Categories** | `dev-packages`, `docs-reference` (Org Default) + `github` (Agent Policy) |
| **Scoped User × Agent Grants** | `api.github.com`, `*.githubusercontent.com`, `hub.docker.com` |
| **Upload vs Download Caps** | `25 MiB/hr` upload (`5 MiB` burst) vs `500 MiB/hr` download |
| **Trusted Shared Registries** | `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`, `crates.io`, `proxy.golang.org` |
| **Decision Auditor** | `async-stream` (`claude-haiku-4-5`, Fail-Closed) |

### Recipe C — Permissive Research Chief of Staff (with Quotas + Collusion Guard)

Best for executive Chief-of-Staff and open-web research agents that need broad read access across the public web while staying strictly protected against SSRF, bulk exfiltration, and unauthorized multi-agent coordination.

| Setting | Recommended Value |
|---|---|
| **Org Ceiling** | All 7 hard-deny invariants locked + `tunneling-proxy`, `paste-bins`, `file-sharing-anon`, `crypto-mining` banned + `*.onion` denied |
| **Agent Policy Posture** | `open` + explicit deny `*.dropbox.com` |
| **Upload vs Download Caps** | `15–20 MiB/hr` upload (`3 MiB` burst) vs `750 MiB/hr` download |
| **Unique New Domains / Hr** | `45 domains/hr` |
| **Collusion Guard** | Active (`15m` window) → **`suspend_actor_and_page_human`** |
| **Decision Auditor** | **`inline-risky-post`** (`claude-haiku-4-5`, **Fail-Closed → `quarantine_egress`**) |

---

## 4. Runtime Integration (TypeScript)

Pass the resolved or raw hierarchical policy directly into `SubstrateSandboxProvider.Provision(...)` or run the unified runtime pipeline via `EgressGovernanceRuntime`:

```typescript
import { ParseEgressGovernanceBundle } from '@memberjunction/ai-core-plus';
import {
    CompileHierarchicalEgressRules,
    EgressGovernanceRuntime,
    SubstrateSandboxProvider,
} from '@memberjunction/ai-agent-harness';

const { Bundle } = ParseEgressGovernanceBundle(storedSettingsJson, 'developer-workstation');

// 1. Compile directly into atenet-egress Substrate rules
const compiled = CompileHierarchicalEgressRules({
    Policy: Bundle.Hierarchy,
    McpServerHost: 'mcp.company.example',
});

// 2. Or pass straight to SubstrateSandboxProvider.Provision(...)
await substrateProvider.Provision(workspaceKey, {
    EgressGovernance: Bundle.Hierarchy,
});

// 3. Enforce policy + quotas + collusion + small-model auditor on host telemetry flows
const runtime = new EgressGovernanceRuntime({
    Policy: Bundle.Hierarchy,
    AuditModelClient: hostAuditModelClient,
});
const outcome = await runtime.EvaluateFlow(outboundFlow);
```

---

## 5. Troubleshooting

| Symptom | Likely Cause | Resolution |
|---|---|---|
| Lower-tier allow rule for a domain or category disappears after resolution | Blocked by Org Ceiling hard-deny invariant, banned category (e.g., `gist.github.com` in `paste-bins`), or Org Ceiling deny rule. | Inspect the **Org Ceiling Clamps & Blocks** box on the **Policy Hierarchy** tab or run the URL in **Live Simulator** to see the winning tier. |
| Quota slider snaps back or shows **Clamped** pill | Requested quota on `Agent`, `User`, or `User × Agent` exceeds the Tier 1 `Org Ceiling` cap. | Either stay within the org ceiling or select Tier 1 **Org Ceiling** (Org Security Admin only) to adjust the ceiling cap. |
| Actor suddenly stops all outbound traffic (`HTTP 403`) while files remain intact | Circuit breaker engaged `quarantine_egress` due to an upload burst, daily cap, unique-domain spike, or collusion alert. | Inspect the alert reason in **Collusion & Auditor**, verify the actor's workspace, and call `QuotaTracker.ReleaseQuarantine(actorId, operatorId, reason)` to resume without rebuilding the sandbox. |
| Legitimate multi-agent build triggers a dead-drop alert on an internal package mirror | Custom internal artifact registry is not in **Safe Read-Only Shared Registries**, or agents are pushing artifacts without sharing an `AuthorizedGroupId`. | Add read-only package mirrors under **Collusion & Auditor → Safe Read-Only Shared Registries**, or tag legitimate MJ agent-bus collaborations with a shared `AuthorizedGroupId`. |
| Risky `POST` requests fail with `quarantine_egress` when the small auditor model is unreachable | `FailClosedOnError` is enabled (recommended default) and the sidecar timed out past `TimeoutMs`. | Verify out-of-band model sidecar health/latency, increase `TimeoutMs`, or switch to `async-stream` temporarily during sidecar maintenance. |
