---
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Add a schema-driven GraphQL resolver coverage ratchet (`graphqlResolverCoverageRatchet.ts`, `resolver-coverage-manifest.json`, and `check:resolver-coverage`) covering all 81 `*Resolver.ts` files (369 operations) with optional live introspection JSON validation, plus adversarial GraphQL pen-IT check bundles (`graphql-resolver-pen-it`, `graphql-wire-auth-ws-pen-it`, and `graphql-fls-sqli-xss-pen-it` for `IT-MJ-0351`..`IT-MJ-0353`).
