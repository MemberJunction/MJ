---
"@memberjunction/ai": patch
"@memberjunction/aiengine": patch
"@memberjunction/ai-prompts": patch
---

Unwrap single-field `API Key` credentials (`{ apiKey }`) to the bare trimmed key string in `FormatCredentialValuesForAIDriver()` before passing resolved `MJ: Credentials` values to AI model drivers in `ResolvePlatformAICredential`, `BaseModelRunner.resolveCredentialById`, and `AIEngine`. Multi-field credentials (Vertex AI `Google Cloud Platform`, `AWS IAM`, `Azure Service Principal`, and `API Key with Endpoint` with a non-empty `endpoint`) remain JSON-encoded, and credentials resolving to empty values fail over cleanly instead of returning a truthy `'{"apiKey":""}'` string.
