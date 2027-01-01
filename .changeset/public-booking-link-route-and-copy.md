---
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-app": patch
"@memberjunction/server": patch
---

Fix Public & Team Booking Links Copy Link button and standalone `/book/:profileSlug/:eventSlug` routing:

- Add `document.execCommand('copy')` textarea fallback when Clipboard API rejects or is unavailable, preserve Explorer sub-path (`<base href>`) in copied booking URLs, and show `"Copied!"` check-icon confirmation state with an accessible `aria-live` status region on booking link cards in `@memberjunction/ng-inbox-workspace`.
- Extend Explorer's standalone-route architecture (`STANDALONE_ROUTE_PATHS`, declarative `data: { standalonePage: true }` / `skipExplorerAuthInit`, `IsStandaloneRoute`, `IsActivatedRouteStandalone`, `ShouldSkipExplorerAuthInit`) to preserve `/book/...`, MJ Pages (`/p/...`, `/pages/...`), and any future standalone public routes without stripping URLs or redirecting back to Explorer tabs, while keeping `PreShellGuard` and auth-error handling intact for signed-in standalone routes (`/oauth/callback`, `/office/connect`).
- Add standalone `PublicBookingGuestComponent` at `/book/:profileSlug/:eventSlug` and `/book/manage/:token` backed by MJServer's zero-leak `/booking/v1/*` endpoints (supporting instant confirmation, OTP verification, and OTP-then-host-approval flows; when `MJ_TURNSTILE_SECRET_KEY` is configured, the SPA flow fails closed to the built-in 6-digit email OTP verification step).
- Wire fail-closed Explorer/loopback CORS allowlisting on `mountBookingPublic` (`/booking/v1/*`). For cross-origin production deployments, configure `MJ_EXPLORER_URL`, `MJ_EXPLORER_PUBLIC_URL`, `MJ_BOOKING_ALLOWED_ORIGINS`, or explicit `cors.allowedOrigins`.
