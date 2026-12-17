---
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
---

Add unified first-party anonymous visitor identity (`CoreVisitorService`) with SHA-256 `VisitorKeyHash`, isolated 3P `EnrichmentProfile`, jurisdiction-aware consent, attribution-preserving `MergeVisitorIdentity`, GDPR `ForgetVisitor`, and unified `realtimeWidget/visitorIdentity.ts` delegation; add buffered `EngagementEventService` (`engagement.ingest` WorkQueue handler), `BotEventClassifier`, retroactive attribution helpers, and the `PublicEdgeGuard`-protected `ApiRoute('/engagement')` beacon router.
