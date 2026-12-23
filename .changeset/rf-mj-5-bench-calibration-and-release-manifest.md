---
"@memberjunction/testing-cli": patch
"@memberjunction/cli": patch
---

Add `Inconclusive` verdict classification (HTTP 401/429/5xx, network timeout, missing credentials, model substitution, judge error/malformed output with exit code `2`), empirical variance calibration (`--calibrate <N>`), and shadow/advisory gate mode (`--advisory`) to `mj test benchmark`. Add immutable SHA-bound `release-manifest.json`, independent completeness verification (`--registry-file`, `DependsOn` graph closure, and `--previous-receipt` coverage ratchet with explicit waivers), `EstateCertReceipt.ReleaseManifestHash` binding, and the `mj test estate-certify verify-publish` publish-time lock command.
