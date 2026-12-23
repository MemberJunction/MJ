---
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Add a schema-driven GraphQL resolver coverage ratchet (`graphqlResolverCoverageRatchet.ts`, `resolver-coverage-manifest.json`, and `check:resolver-coverage`) covering all 84 `*Resolver.ts` files (81 in `src/resolvers/` plus 3 in `src/generic/`, 382 operations, 12 subscriptions) with metadata ID verification, probe-inventory verification, separate happy-path/auth-negative tracking, a shrink-only debt baseline, and optional live introspection JSON validation, plus hardened adversarial GraphQL pen-IT check bundles (`graphql-resolver-pen-it`, `graphql-wire-auth-ws-pen-it`, and `graphql-fls-sqli-xss-pen-it` for `IT-MJ-0351`..`IT-MJ-0353`).
