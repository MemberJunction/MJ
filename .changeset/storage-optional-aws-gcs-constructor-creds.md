---
"@memberjunction/storage": patch
---

Allow `AWSFileStorage` and `GoogleFileStorage` to be constructed without environment variables so database-configured `FileStorageAccount` credentials passed via `initialize(config)` work cleanly. Defer SDK client creation when credentials are not present at construction time, merge `initialize(config)` values over optional env/config defaults, and throw an actionable configuration error when operations or partial initializations run without required credentials.
