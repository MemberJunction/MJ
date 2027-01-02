---
"@memberjunction/testing-engine": minor
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add the extensible continuous live-stack white-hat security verification harness directly onto the MemberJunction Testing Framework:

- Add `SecurityRedTeamTestDriver` (`@RegisterClass(BaseTestDriver, 'SecurityRedTeamTestDriver')`) and declarative `Security Red-Team` test type, `IT-SEC-0001..0005` test definitions, and `"White-Hat Security Verification Suite"` metadata so security verification runs natively via `mj test run` / `mj test suite` and logs SHA-256 bound scorecards into `MJ: Test Runs` / `MJ: Test Suite Runs`.
- Add the pluggable `@RequiresSubclass()` `BaseSecurityProbe` registry (`ClassFactory`) with 8 built-in Tier 1 deterministic probes covering HTTP/Auth/CORS, `graphql-ws` & operation limits, multi-principal RLS/FLS & impersonation boundaries, isolated Remote Ops (`/graphql/ops`, `/api/v1/ops/:opName`), MJ Pages passcode gate, MCP & A2A servers, local `SSRFGuard` & `NunjucksSandbox` verification, and dynamic BizApps estate discovery (`--profile full-bizapps`, explicitly excluding demo schemas such as `more-cheese`).
- Refactor `scripts/security/live-security-verification.mjs` to delegate directly to `@memberjunction/testing-engine` with zero duplication, strict public HTTPS default (`--allow-local-target` opt-in for ephemeral Docker targets), `--profile mj-core | full-bizapps | smoke`, and `--load-module` support for downstream OpenApp probes.
- Wire `.github/scripts/check-fls-wire-bundles-ran.mjs` onto `integration-postgres` in `.github/workflows/integration.yml` to close the PostgreSQL over-the-wire FLS parity gap.
