# Mobile UI E2E flows (Maestro)

End-to-end UI flows for the MemberJunction mobile app, driven by [Maestro](https://maestro.mobile.dev)
against the iOS Simulator or Android Emulator. These complement the two non-UI suites:

- **Unit tests** — `pnpm test` (Vitest, mocked backend). Pure-logic layer.
- **Integration tests** — `pnpm run test:integration` (Vitest, **live MJAPI**). Service
  layer against a real backend. See [`../src/__tests__/integration/README.md`](../src/__tests__/integration/README.md).
- **UI E2E (this folder)** — Maestro drives the real native app on iOS Simulator / Android Emulator.

## Flows

| Flow | What it verifies |
|---|---|
| `01-boot-smoke.yaml` | Authenticated cold launch lands on the 4-tab Home screen (`tab-home`, `tab-chats`, `tab-apps`, `tab-you`) with `New conversation` and `Talk`. |
| `02-new-conversation.yaml` | Tapping `New conversation` opens the shared welcome state, starter prompts, and `@` mention picker (`Agents & people`). |
| `03-interactive-component.yaml` | Deep-links to `memberjunction://interactive-demo`, renders a stateful React component via `DomComponentHost`, and verifies `Count: 0 -> 1 -> 2`. |
| `04-render-showcase.yaml` | Deep-links to `memberjunction://markdown-preview` and verifies native syntax highlighting, HTML->RN rendering, and `react-native-svg` charts without crashing. |
| `05-app-host.yaml` | Deep-links to `memberjunction://apps`, verifies metadata-driven hosted apps (`Open Data Explorer`), mounts the sample Field Notes resource, and verifies desktop-only fallback copy. |
| `06-explorer-and-profile.yaml` | Deep-links to `memberjunction://explorer` and `memberjunction://profile`, verifies Data Explorer, Profile & settings, exercises the reactive `Appearance` (light/dark/system) toggle, and confirms `Sign out`. |
| `07-voice-graceful.yaml` | Deep-links to `memberjunction://voice-mode` and asserts a terminal outcome (live voice call or honest unavailable/ended fallback) without hanging on `Connecting`. |
| `08-navigation.yaml` | Verifies the 4-tab shell (`tab-home`, `tab-chats`, `tab-apps`, `tab-you`), Home doors (`Data Explorer`, `Apps`, `Talk`), and `All chats` -> `Conversations` navigation. |
| `09-dashboard-composer.yaml` | Deep-links to `memberjunction://explorer/dashboards`, opens `New dashboard`, and verifies query-panel selection (`Panels · 1`) without mutating server state. |

All custom-scheme deep links use `memberjunction://` (matching `app.json`'s `expo.scheme`).
The first custom-scheme open on iOS may raise an `"Open in MJ Mobile?"` system prompt; flows
dismiss it automatically via an optional conditional tap.

## Prerequisites

1. **Maestro** + JDK 17 (`brew install openjdk@17`, then the Maestro install script).
2. **Metro** running: `pnpm start` (from `packages/MobileApp/`), or a Release/embedded bundle build.
3. **MJAPI** running on `:4000` (override via `EXPO_PUBLIC_MJ_API_PORT`) against a migrated database.
4. The app (`org.memberjunction.mobile`) **installed and authenticated** on a booted simulator/emulator
   (valid token in secure-store via `memberjunction://auth` OAuth login or Developer options JWT).

## Run

```bash
export JAVA_HOME="$(brew --prefix openjdk@17)/libexec/openjdk.jdk/Contents/Home"
export PATH="$HOME/.maestro/bin:$JAVA_HOME/bin:$PATH"

# single flow
maestro test .maestro/01-boot-smoke.yaml

# full suite
maestro test .maestro/
```
