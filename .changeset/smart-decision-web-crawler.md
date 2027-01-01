---
"@memberjunction/content-autotagging": patch
"@memberjunction/content-pipeline-base": patch
"@memberjunction/content-pipeline": patch
---

Add RFC 9309 `RobotsTxtPolicy` enforcement (`Allow`/`Disallow` longest-match with UTF-8 octet normalization, ReDoS-safe wildcard `*`/`$` matching, `User-Agent` specificity, per-attempt capped `Crawl-delay`, fail-open 404 / RFC 9309 §2.3.1.4 fail-closed 5xx defaults with configurable overrides), bounded single-hop SSRF-hardened `ExternalDestinationPolicy` (private-IP/scheme/redirect-chain blocking, host allowlists, tenant path-prefix scoping, optional `<iframe>` discovery), and a resumable two-stage shallow-crawl + decision-guided `IPageSelectionStrategy` / `DecisionGuidedPageSelector` (`AIDecisionRunner`-ready with non-fatal optional Playwright screenshot capture) to `WebsiteCrawl` and `HeadlessPageRenderer`.
