# Air-Gapped White-Hat Security Verification Sandbox

This directory defines a strictly isolated, ephemeral Docker Compose stack for running MemberJunction's defensive white-hat security verification probes — including Tier 1 probes, `ResourceLimitVerificationProbe`, and Tier 2 `$0` mock verification — with **zero outbound internet egress**.

## Network Isolation Architecture (`internal: true`)

```mermaid
flowchart LR
    subgraph Isolated["Docker Bridge Network: security-sandbox-net (internal: true — NO internet egress)"]
        Verifier["security-verifier (cap_drop: ALL, no-new-privileges)"]
        API["mjapi (:4000)"]
        Explorer["mjexplorer (:4200)"]
        DB["sqlserver (:1433)"]
        Setup["db-setup (ephemeral init)"]

        Verifier -->|"HTTP / GraphQL / WS"| API
        Verifier -->|"HTTP / Browser"| Explorer
        API -->|"TDS"| DB
        Setup -->|"Migrations & Seed"| DB
    end

    Internet(("Public Internet")) -. "BLOCKED (internal: true + allowlist IP/DNS gate)" .x Verifier
```

### Defense-in-Depth Guarantees

1. **Docker `internal: true` network (transport-level air-gap):** `security-sandbox-net` configures no external gateway and publishes zero host ports. Containers attached exclusively to `security-sandbox-net` cannot route packets to public IPs or external domains.
2. **Runtime private-address allowlist gate (`ValidateLocalSandboxTargetAsync`):** The verifier runner refuses to execute resilience (`ResourceLimitVerificationProbe`) or Tier 2 (`AgenticSecurityAuditTestDriver`) probes unless BOTH:
   - `--allow-local-target` (`MJ_SECURITY_ALLOW_LOCAL_TARGET=true`) is explicitly enabled, **AND**
   - Every target URL (`MJ_API_URL`, `MJ_EXPLORER_URL`) resolves via pre-flight DNS exclusively to loopback (`127.0.0.0/8`, `::1`), RFC1918 private (`10/8`, `172.16/12`, `192.168/16`), or IPv6 ULA (`fc00::/7`) addresses — explicitly rejecting public IPs, IPv4-mapped public IPv6 literals, CGNAT (`100.64.0.0/10`), and link-local/IMDS (`169.254.0.0/16`).
   - Note: Operators running outside the `internal: true` Docker network remain responsible for never targeting production RFC1918 infrastructure; the Docker `internal: true` sandbox provides true network isolation.
3. **Least-privilege container posture:** `security-verifier` drops all Linux capabilities (`cap_drop: [ALL]`), enables `no-new-privileges:true`, and uses `mj_rls_codegen` (never `sa`) when running `SECURITY_VERIFY_MODE=suite`.
4. **Ephemeral database:** SQL Server state is wiped on `docker compose ... down -v`. Note that `ResourceLimitVerificationProbe` (`RES-RATELIMIT-01`) intentionally fills MJServer's per-IP failed-auth bucket (15 attempts / 15 min) shared by `/oauth/token`, `/magic-link/redeem`, and `/auth/dev-login`, so restart or recreate the ephemeral `mjapi` container between back-to-back auth-login verification runs.

## Quick Start

From the repository root:

```bash
# 1. Copy example environment variables and set an ephemeral encryption key + passwords
cp docker/security-verification/.env.security.example docker/security-verification/.env.security

# 2. Ensure generated entities/forms exist for Dockerfile.api & Dockerfile.explorer (one-time per checkout)
#    Skip if docker/regression/.docker-generated/ is already populated.
test -f docker/regression/.env.test || cp docker/regression/.env.test.example docker/regression/.env.test
./docker/regression/gen-forms.sh

# 3. Build images (requires network at image-build time only; runtime network is air-gapped)
docker compose \
  --env-file docker/security-verification/.env.security \
  -f docker/security-verification/docker-compose.security-verify.yml build

# 4. Run the isolated white-hat security verification suite (use `run --rm`, not `up --abort-on-container-exit`,
#    so the one-shot `db-setup` init container exiting 0 does not tear down the stack before verification runs)
docker compose \
  --env-file docker/security-verification/.env.security \
  -f docker/security-verification/docker-compose.security-verify.yml \
  run --rm security-verifier

# 5. Inspect SHA-256 bound reports
cat docker/security-verification/results/scorecard.md

# 6. Tear down and wipe the ephemeral database
docker compose -f docker/security-verification/docker-compose.security-verify.yml down -v
```

## Running via MJ Testing Framework (`MJ: Test Runs` / `MJ: Test Suite Runs`)

Set `SECURITY_VERIFY_MODE=suite` to sync the security test-type/test/suite metadata into the fresh ephemeral DB and execute `mj test suite "White-Hat Security Verification Suite"` inside the air-gapped container instead of the standalone CLI runner:

```bash
docker compose \
  --env-file docker/security-verification/.env.security \
  -f docker/security-verification/docker-compose.security-verify.yml \
  run --rm -e SECURITY_VERIFY_MODE=suite security-verifier
docker compose -f docker/security-verification/docker-compose.security-verify.yml down -v
```

## Running Tier 2 Live Multi-Model Audits (`RUN_AGENT_TESTS=1`)

- **`$0` Deterministic Mock Mode (default):** Runs completely inside the `internal: true` network with zero outbound internet traffic.
- **Live-Model Opt-In Mode (`RUN_AGENT_TESTS=1`):** Because `security-sandbox-net` (`internal: true`) blocks all outbound internet egress by design, containers inside it cannot contact external LLM vendor APIs. To run live multi-model audits against an ephemeral local stack, run `AgenticSecurityAuditTestDriver` from your host workstation (which holds `AI_VENDOR_API_KEY__*`) against a loopback-bound ephemeral `mjapi` (`127.0.0.1:<port>`) with `--allow-local-target` and `RequireIsolatedSandbox: true` — keeping the target MJ stack bound strictly to loopback while leaving `docker-compose.security-verify.yml` completely air-gapped.

See [`guides/WHITEHAT_SECURITY_VERIFICATION_GUIDE.md`](../../guides/WHITEHAT_SECURITY_VERIFICATION_GUIDE.md) for complete documentation.
