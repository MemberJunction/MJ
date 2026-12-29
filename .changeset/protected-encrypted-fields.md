---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/core-actions": minor
"@memberjunction/action-runtime-host": minor
"@memberjunction/server": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ng-credentials": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/encryption": minor
---

Security fix in encrypted field handling. `MJ: Credentials.Values` and the other core secret fields (`IsProtectedEncryptedField` in `@memberjunction/core`) are now used only by server-side code, which still reads them decrypted; API callers and sandboxed Runtime actions get the placeholder `[!ENCRYPTED$]`, whatever the field's settings say. Cache-invalidation broadcasts and CloudEvents leave out the row of any entity with an encrypted field the API may not decrypt; CloudEvents carry its key and the names of the changed fields instead. Changing a field's encryption settings on `MJ: Entity Fields` is now Owner-only. The credential form shows that values are stored and replaces them only when asked. An API client that read `MJ: Credentials.Values` has to move that read to the server.
