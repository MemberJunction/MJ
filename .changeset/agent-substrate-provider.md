---
"@memberjunction/ai-agent-harness": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/code-execution": patch
---

Add Agent Substrate sandbox provider support with aligned `ateapi.v1` wire payloads, Day-1 portable `DISK` fidelity and warm idle TTL defaults (with `MEMORY` as an optional turbo fast-path), synchronous snapshot durability before `CreateTag`, zero-credential placeholder-only environment resolution (blocking vendor key fallbacks and plaintext delegated GitHub tokens), `actorJwt` verification in `MCPServer`, and kind setup script improvements for arm64 hosts without `/dev/kvm`.
