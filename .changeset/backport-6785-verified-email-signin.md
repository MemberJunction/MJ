---
"@memberjunction/server": patch
"@memberjunction/ai-mcp-server": patch
---

Security fix in sign-in email verification (#6785).

- Sign-in refuses an identity provider token whose `email_verified` (or Entra ID `xms_edov`) claim is false, before the user lookup and before automatic user creation. This applies to MJServer sign-in, MCP server bearer tokens and the MCP OAuth proxy.
- Each auth provider accepts a new `requireVerifiedEmail` option (default off). When it is on, sign-in needs a verified claim and uses only the token's `email` claim to find the user.
