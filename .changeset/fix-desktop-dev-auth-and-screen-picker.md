---
"@memberjunction/server": patch
"@memberjunction/desktop-app": patch
---

Local development auth can accept the bundled desktop shell origin `app://mj-shell` only when `MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN=true`, Node is not in production, and local dev auth is already enabled. Every other localhost, proxy, and socket check stays in place, and the origin is still rejected when the flag is unset. In that same non-production opt-in, CORS allows the exact origin with credentials for `/auth/dev-login`, `/auth/dev-users`, and GraphQL. Desktop shells launched with an external `--url` open a sandboxed screen-share picker that shares only after an explicit Share click.
