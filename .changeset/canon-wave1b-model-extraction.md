---
"@memberjunction/content-pipeline-base": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/core-entities": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/integration-test-suite": minor
---

Replace rule-based concept synthesis in ContentPipeline `GraphStage` with model extraction via the `Graph Concept Extraction` managed prompt (D56): opaque section/item provenance aliases, every extracted concept and edge written `Proposed`, strict output validation that rejects over-length or malformed entries instead of truncating them, and a prompt whose untrusted data (section text, title, heading path, tags, URL, file type, existing concepts) sits in data blocks it cannot close. No model configured means `Outcome.Skipped` with no writes (D58); a provider failure is a failure that carries its spend (`GraphModelExtractionError`); an unparseable or fully rejected response is flagged `ExtractionFailed`; an unknown call cost is reported as `null`, never 0. The AI configuration decides sampling parameters. Removes the unused rule-based clustering (`ConceptSeedClustering`, `SynthesizeCluster`), updates the `IContentSourceGraphOverlayConfig` JSON type (`MaxCostPerRunUSD`, `AIConfigurationID`, `ExtractionPromptName`), adds per-section content-hash caching and per-source cost caps, dual-DBMS deterministic (`IT201`) and live-model (`IT202`) wave 1b checks, and an SG5 replay recorded through the product extractor with its recorder committed.
