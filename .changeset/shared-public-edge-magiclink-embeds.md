---
"@memberjunction/global": patch
"@memberjunction/server-extensions-core": patch
"@memberjunction/server": patch
"@memberjunction/standards": patch
---

Add framework-agnostic public edge DTOs, hardened `PublicEdgeGuard` security controls (fail-closed CORS, `frame-ancestors` CSP, trusted proxy IP/geo extraction, atomic Redis Lua ZSET sliding-window rate limiter with in-memory fallback, hardened Turnstile and signed-timestamp honeypot verification, scoped `Anonymous`-only session tokens), and MagicLink `anonymous-embed` invite domain enforcement and lifecycle methods.
