---
"@memberjunction/component-registry-client-sdk": patch
"@memberjunction/server": patch
---

Component Registry Client SDK: new `CreateComponentRegistryClient` and `GetComponentRegistryURI`. They make a client for a `MJ: Component Registries` record with the `REGISTRY_URI_OVERRIDE_<NAME>` variable and the API key from `REGISTRY_API_KEY_<ID>`, `REGISTRY_API_KEY_<NAME>`, the registry settings, or the credential "Component Registry: <Name>". The MJServer component registry resolver now uses them, with no change in behavior, so server code outside MJServer can fetch registry components with the same rules.
