---
"@memberjunction/integration-test-suite": patch
---

IT02 (`runquery-cache`): the ambient-user permission check moves out of Q22 into its own check, Q23. Q23 reports a skip, instead of passing silently, when the role-less fixture user is missing, and it asserts the actual permission-refusal message rather than treating any thrown error as a denial.
