---
"@memberjunction/core": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-shared": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Introduce the 5-group AI Administration workspace (`Operate`, `Govern`, `Infra`, `Build`, `Observe`) and first-class AI Governance & Privacy Hub in MJ Explorer:

- **AI App 5-Group IA (`metadata/applications/.ai-application.json`)**: Replace the 9 flat AI tabs with 5 collapsible, `UserInfoEngine`-persisted workspace group containers (`AIOperateResource`, `AIGovernanceResource`, `AIInfraResource`, `AIBuildResource`, `AIObserveResource`), while preserving 100% of existing AI App capabilities and adding backwards-compatible `MOVED_NAV_ITEMS` redirects for all 9 legacy tabs and the retired `Agent Feedback` app.
- **Flagship Governance Hub (`Govern`)**: Add L0 pure governance core (`ai-governance-core.ts`) and 6 resource views backed by `AIEngineBase` / `AIPrivacyPolicyEvaluator`: Vendor Agreements & Terms (master-detail CRUD, freshness/renewal alerts, append-only term rollover), Privacy Requirements (CRUD + Monotonic Lattice Join `⊔` visualizer), Credential Bindings (optional-credentials / env-var fallback transparency), Live 6-Step Policy Simulator (interactive dry-run + remediation hints + failover posture), Redaction Modes (`MJ: Redaction Modes`), and Compliance Audit (`PrivacyEvaluationJSON` inspector).
- **Upgraded Operate, Infra, Build & Observe Views**: Command Center governance posture strip & alerts; Models & Vendors Matrix + Vendors Directory with `HostingType` & ZDR badges; Configurations `ParentID` & `DefaultPrivacyRequirementID` badges; Realtime Bridges resource; Agents Privacy filter/badge + embedded Hierarchy & Editor tab; Prompts Privacy filter/badge + Model Priority Matrix view + embedded Version History tab; single-rail Observe Analytics + Testing & Feedback; Knowledge Hub Redaction Modes deep-link.
