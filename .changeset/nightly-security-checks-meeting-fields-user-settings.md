---
"@memberjunction/integration-test-suite": patch
---

Fix two security checks that failed every night: LC7 no longer removes a role that another entity's fields depend on, and RF1 uses an entity without a native row-level-security policy.
