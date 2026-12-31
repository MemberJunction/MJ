---
"@memberjunction/server": patch
"@memberjunction/ai-mcp-server": patch
---

Treat a `null` or blank `email_verified` or `xms_edov` claim as missing at sign-in, as the MJServer README describes. Such a token was refused as unverified even with the default settings, on both MJServer and the MCP server. When a verified email is required, a blank claim is still refused unless the provider is listed in `userHandling.verifiedEmailOptionalProviders`.
