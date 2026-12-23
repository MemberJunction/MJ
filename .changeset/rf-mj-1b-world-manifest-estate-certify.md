---
"@memberjunction/core": minor
"@memberjunction/testing-engine": minor
"@memberjunction/testing-integration": minor
"@memberjunction/testing-cli": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/cli": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add unified `WorldManifest` schema, validator, additive OpenApp DAG composer, `{{world.*}}` variable resolver, and Node IO subpath; add `PlaywrightTestDriver` and `metadata/test-types/.playwright-test-type.json`; add fail-safe `IntegrationTestDriver` `noTeardown` mode (`MJ_ESTATE_CERTIFICATION=1` / `MJ_IT_NO_TEARDOWN=1`); register all 26 Core MJ `packages/IntegrationTests/world/*.mjs` seeders in `world-modules`; wire `docker/regression/world-vars.mjs`; wire `EvaluateSuiteSkipGate` into `mj test run`; and add `mj test estate-certify` CLI command with SHA-bound receipts and opt-in release certification workflow documentation.
