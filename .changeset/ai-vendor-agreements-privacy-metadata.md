---
"@memberjunction/ai": minor
"@memberjunction/ai-agent-harness": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-bridge-server": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-reranker": minor
"@memberjunction/ai-vector-sync": minor
"@memberjunction/aiengine": minor
"@memberjunction/core-entities": minor
"@memberjunction/mobile-app": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/search-engine": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/tag-engine": minor
"@memberjunction/templates": minor
---

Add the **AI Vendor Agreements & Privacy Metadata** subsystem across SQL Server, PostgreSQL, CodeGen entities/forms, AI engines, model runners, agents, and non-prompt AI call paths:

- **Schema & Seed Metadata:** Adds `AIVendorAgreement`, `AIVendorAgreementTerm`, `AIVendorAgreementCredential`, and `AIPrivacyRequirement` (each with a typed `JSONType` `Configuration` column and generated `.ConfigurationObject` accessors), plus additive columns on `AIModelVendor` (`HostingType`), `AIConfiguration` (`DefaultPrivacyRequirementID`), `AIAgent` (`PrivacyRequirementID`), `AIPrompt` (`PrivacyRequirementID`), and `AIPromptRun` (`CredentialID`, `PrivacyRequirementID`, `VendorAgreementTermID`, `DeveloperAgreementTermID`, `PrivacyEvaluationJSON`), with full SQL Server 2022 and PostgreSQL 16 parity. Seeds only the generic `True ZDR` and `No Training` privacy requirements (zero real vendor terms).
- **Validation, Caching & Evaluator:** Enforces append-only immutability and non-overlapping effective-date windows on `MJAIVendorAgreementTermEntityExtended`, caches all privacy metadata in `AIEngineBase`, and evaluates candidates in `AIPrivacyPolicyEvaluator` with a monotonic field-wise strictness lattice (`Instance ⊔ Configuration ⊔ Agent ⊔ Prompt ⊔ Run`), multi-developer `AppliesOnAllPlatforms` composition, `Custom` model-specific signed exemptions, FLS-safe resolution, and typed `ConfigurationObject` runtime/audit usage (`StaleTermWarningDays`, `AuditTag`, `AccountIdentifier`, `ContractReference`, `ExemptionApprovalReference`, `ProviderOrganizationId`).
- **Dual-Check Enforcement & L0 Backstop:** Preserves `CredentialID` through credential resolution, enforces Check #1 (selection/`ExecutionPlanner`) and Check #2 (pre-call verification including failover/retry) across `BaseModelRunner`, `AIPromptRunner`, `AIEmbeddingRunner`, `AIImageGenerationRunner`, `AIDecisionRunner`, `BaseMediaRunner`, `AIRerankerRunner`, `BaseAgent`, Realtime sessions, external agent harnesses, `AIEngine.CreateGovernedAIDriver`, rerankers, and templates, backed by an L0 `AsyncLocalStorage` guard on `BaseModel`. Remains a zero-overhead no-op when no privacy requirement is configured.
