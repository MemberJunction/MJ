---
"@memberjunction/actions-base": patch
---

Define `BridgeHandler` and `BridgeHandlerMap` locally in `@memberjunction/actions-base` instead of importing them from `@memberjunction/code-execution`, removing `@memberjunction/code-execution` (and transitively `@memberjunction/network-utils` and `isolated-vm`) from browser and isomorphic dependency graphs.
