---
"@memberjunction/integration-test-suite": patch
"@memberjunction/cli": patch
---

IT-MJ-0353 passes again: FS1 accepts the server's fixed "view query failed" message for the payloads the data provider refuses, and gains a payload that only the provider's screen stops. The ad-hoc SQL probes move from FS2 to a new FS5, which skips when the server has no read-only database connection. The CLI README documents `mj test estate-certify verify-publish`.
