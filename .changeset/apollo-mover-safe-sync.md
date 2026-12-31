---
"@memberjunction/actions-apollo": patch
---

Add generic mover-safe cross-organization person and organization sync (`ApolloPersonSyncEngine`, `IApolloPersonStoreAdapter`, `FlatFKContactStoreAdapter`, and `JunctionRelationshipStoreAdapter`) with strict cross-org identity resolution (`ApolloPersonID` -> canonical `/in/<slug>` `LinkedInURL` -> current/historical `Email`, never auto-merging name-only matches), concurrency serialization and transactional employer-move handling with email history preservation on transaction-capable providers, `FillEmptyOnly` organization merge protection with strict zero-write idempotency, delta-gated discovery filtering, and backwards-compatible routing in `ApolloEnrichmentAccountsAction` and `ApolloEnrichmentContactsAction`.
