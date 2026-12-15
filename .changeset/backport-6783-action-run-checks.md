---
"@memberjunction/actions-base": patch
"@memberjunction/core-actions": patch
"@memberjunction/server": patch
---

Security fix in action run checks (#6783).

- The action run authorization policy is shared code in `@memberjunction/actions-base` (`EvaluateActionRunAuthorization`, `CheckActionRunAuthorization`, `ActionClassAuthorizesCaller`). `@memberjunction/server` re-exports the first two from its old path.
- Test Runtime Action tests only Runtime actions (`NOT_RUNTIME_ACTION` otherwise) that the caller may run (`NOT_AUTHORIZED` otherwise). Inline code needs an Owner-type caller; anyone else gets `OWNER_REQUIRED` and nothing runs.
