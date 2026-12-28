---
"@memberjunction/mobile-app": patch
---

Salvage Android OAuth redirect handling, Auth0 sign-out SSO handover, and deep-link chat handoff hardening from PR #6179:
- Intercept Android OAuth callback Intents (`<scheme>://auth?...` / `/auth?...`) in `app/+native-intent.tsx` and call `WebBrowser.maybeCompleteAuthSession()` in `useAuth0Auth` / `useMsalAuth` so Chrome Custom Tabs callbacks never hit `+not-found`.
- Add one-shot `fresh-login` (`prompt=login`) flag and optional `/v2/logout` (`auth0-session`) teardown so shared-device Auth0 sign-out hands over to the next user.
- Replace URL-query `autosendAttachment` with an in-memory one-time `pending-chat-handoff` store and gate URL `?autosend` and `/devchat` strictly behind `__DEV__`.
- Bound `UnregisterDeviceToken()` with a 3s timeout and wipe `MMKVStorageProvider` directly on sign-out, plus clean up stale `:4001` port references in docs.
