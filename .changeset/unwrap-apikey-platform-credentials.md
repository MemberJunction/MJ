---
"@memberjunction/ai": patch
"@memberjunction/aiengine": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-vertex": patch
---

Unwrap single-field `API Key` credentials (`{ apiKey }`) to the bare trimmed key string in `FormatCredentialValuesForAIDriver()` before passing resolved `MJ: Credentials` values to AI model drivers in `ResolvePlatformAICredential`, `BaseModelRunner.resolveCredentialById`, and `AIEngine`. Multi-field credentials (Vertex AI `Google Cloud Platform`, `AWS IAM`, `Azure Service Principal`, and `API Key with Endpoint` with a non-empty `endpoint`) and brace-prefixed values remain JSON-encoded, and credentials resolving to empty values fail over cleanly (or throw on explicit per-request `credentialId` overrides) instead of returning a truthy `'{"apiKey":""}'` string. Also teach `ParseVertexAICredentials` to accept bare Google Cloud API key strings for Vertex AI's global route and stop interpolating V8's `SyntaxError.message` into `VertexCredentialsError` so malformed keys never leak secret prefixes.
