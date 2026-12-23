---
"@memberjunction/testing-engine": patch
"@memberjunction/testing-integration": patch
"@memberjunction/cli": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add unified `WorldManifest` schema, validator, additive OpenApp DAG composer, `{{world.*}}` variable resolver, and Node IO subpath; add `PlaywrightTestDriver`; add `IntegrationTestDriver` `noTeardown` mode (`MJ_ESTATE_CERTIFICATION=1` / `MJ_IT_NO_TEARDOWN=1`); register all 26 Core MJ `packages/IntegrationTests/world/*.mjs` seeders in `world-modules`; wire `docker/regression/world-vars.mjs`; and add `mj test estate-certify` CLI command with SHA-bound receipts and opt-in release certification workflow documentation.
