# Cross-Platform v1.1 — Wearables & Automotive (watchOS, WearOS, CarPlay, Android Auto)

> **Status:** Deferred follow-up epic (per ADR-8 in [README.md](./README.md))  
> **Primary Workflow:** Hands-free / glanceable realtime voice chat with MemberJunction agents  
> **Baseline:** `0` files, `0` plugins, `0` native targets across the repository

---

## 1. Prerequisites from v1

Do not start v1.1 until the following v1 deliverables are complete:
1. **LiveKit-only mobile realtime (`Slice 2A`):** `@livekit/react-native` backed by L0 `@memberjunction/livekit-room-core` + MJ `RealtimeBridge` binding, plus iOS `UIBackgroundModes: ["audio"]` and Android foreground microphone service.
2. **Expo CNG & brand-factory pipeline (`Slice 3A`):** `packages/MobileApp` stays on Expo Continuous Native Generation (no permanent ejection to bare React Native) so each branded build dynamically stamps watch/car bundle IDs (e.g., `org.client.app.watchkitapp`), App Group IDs, entitlements, and icons at `expo prebuild` time.
3. **Apple CarPlay Entitlement (Lead Time: 2–6 Weeks):** Submit the Apple Developer Portal request for `com.apple.developer.carplay-communication` **4–6 weeks before** starting Slice 4C.

---

## 2. Platform & Store Entitlement Constraints

| Surface | Allowed Category | Hard Constraints | Target v1.1 Architecture |
|---|---|---|---|
| **Apple CarPlay** | Communication (VoIP/Messaging) or Audio | Manual Apple entitlement required (`com.apple.developer.carplay-communication`). **Freeform chat UI, custom views, and keyboards are forbidden.** Must use `CarPlay.framework` templates. | `CPListTemplate` (max 5 pinned agents) + **CallKit** VoIP audio session backed by the iPhone's LiveKit voice session (`UIBackgroundModes: ["audio", "voip"]`) + `CPNowPlayingTemplate` for audio briefings + **Siri App Intents** ("Ask [Agent]...", "Call [Agent]"). |
| **Android Auto** | Calling / Messaging / Media | Strict Google Play Auto Driver Distraction review via Jetpack Car App Library (`androidx.car.app`). Structured templates only. | Lightweight Kotlin `CarAppService` (`ListTemplate`) + foreground mic/audio service reusing the phone's LiveKit bridge + Google Assistant App Actions (`shortcuts.xml`). |
| **Apple Watch (`watchOS`)** | Companion SwiftUI Watch App + Complications | React Native does **not** run on watchOS. Direct WebRTC is impractical on-watch due to battery/codec limits. | (1) Actionable APNs notifications (approve/reject/quick reply, zero native watch code); (2) Native SwiftUI companion target (`@bacons/apple-targets` pattern) synced via `WatchConnectivity` with 1-tap Talk orb (push-to-talk / phone LiveKit handoff), 5 recent threads, and Watch Complication. |
| **WearOS** | Native Jetpack Compose for Wear OS + Tiles | React Native does **not** run on WearOS. | Actionable FCM notifications + native Kotlin/Compose Wear OS module synced via Wearable Data Layer API (`DataClient`/`MessageClient`), Wear Tile for 1-tap voice launch, push-to-talk / phone-tethered session, recent replies & approvals. |

---

## 3. Planned v1.1 Slices

| Slice | Packages / Paths Touched | Deps | Parallel? | Acceptance Criteria | Est. |
|---|---|---|---|---|---:|
| **4A: iOS Siri App Intents & Actionable Watch Notifications** | `packages/MobileApp` (Expo config plugin + Swift `AppIntents` extension) | v1 (2A, 2B) | Yes | "Hey Siri, ask/call [Agent]" initiates voice session; interactive APNs/FCM notification actions work on Apple Watch & WearOS with zero separate watch app | 5–7d |
| **4B: Companion watchOS (SwiftUI) & WearOS (Compose) Voice Apps** | `packages/MobileApp/targets/watch`, `packages/MobileApp/targets/wear` (Expo CNG plugins) | 4A | Yes | 1-tap voice launch, push-to-talk / LiveKit phone handoff, Watch Complication / Wear Tile, 5 recent threads; auth synced via `WatchConnectivity` / Wearable Data Layer; brand-stamped by `mj-native-brand` | 12–15d |
| **4C: CarPlay (CallKit + `CPListTemplate`) & Android Auto (`CarAppService`)** | `packages/MobileApp/targets/carplay`, `packages/MobileApp/targets/android-auto` | 4A + Apple entitlement | After entitlement | 1-tap agent picker launching hands-free CallKit / CarApp LiveKit audio session; passes Apple CarPlay & Google Play Auto driver-distraction review | 10–14d |
