---
"@memberjunction/core-entities": patch
"@memberjunction/server": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/integration-test-suite": patch
---

Repair failing CI and nightly checks. The generated descriptions of `AppliesOnAllPlatforms` (`MJ: AI Vendor Agreement Terms`) and `Name` (`MJ: AI Vendor Agreements`) now match their migration. An inbox test no longer fails on weekends, and the agent inheritance checks grant the permissions that agents need since access became private by default. No runtime behavior changes.
