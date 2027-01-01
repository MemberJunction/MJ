---
"@memberjunction/actions-apollo": patch
---

Add structured `PersonTitleChangeEvent` and post-commit `OnTitleChange` notification hook to `ApolloPersonSyncEngine` so downstream position-change and executive-promotion workflows receive exact before/after title and organization metadata on same-organization title transitions without double-firing on employer moves or breaking zero-write idempotency.
