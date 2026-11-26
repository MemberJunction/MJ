---
"@memberjunction/integration-test-suite": patch
---

`fls-closeout.CO12` selects `EntityID` on its ViewID-only read of the audit trail, as CO19 already did. Without it the Record Changes projection cannot resolve the entity a row is about and fails closed for any caller denied a field on any field-security-enabled entity; on a host that enables field security elsewhere (`MJ: AI Agents`, BizApps Common's People) the unrestricted writer is such a caller, so its control read returned `ID` alone and the check failed.
