---
"@memberjunction/server": patch
---

Decompose `compressionAndEtagMiddleware` into cohesive request-state, ETag evaluation, and compression dispatch helpers while preserving all public exports and HTTP compression/ETag/304 behavior.
