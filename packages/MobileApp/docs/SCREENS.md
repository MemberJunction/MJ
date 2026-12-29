# Screens

Every route in `app/**`, verified directly against the current `origin/next` file tree
(`@memberjunction/mobile-app@6.3.0-edge.7`). Routing is **Expo Router** (file-based): a file's path
*is* its route, group folders in parentheses (such as `(tabs)`, `(home)`, `(chats)`, `(apps)`,
`(you)`) are invisible in URLs, and `[param]` segments are dynamic. The URL scheme is
`memberjunction://`.

Data reaches screens through the hook → service → MJ object model chain
(see [`ARCHITECTURE.md`](ARCHITECTURE.md)); rendering is covered in
[`RENDERING.md`](RENDERING.md). Mockups live in
[`plans/mobile-app-react-native/html/`](../../../plans/mobile-app-react-native/html/).

---

## Shell, tabs & boot

### `app/_layout.tsx` — Root layout *(not a screen)*
- **Route:** wraps every route.
- **Purpose:** establish the global context tree, error boundary, gates, and native stack.
- **Structure:** Imports `@/polyfills` first, calls `LoadHostedMobileResources()` and
  `LoadMobileArtifactRenderers()`, then mounts:
  `RootErrorBoundary` › `ThemeProvider` (`@memberjunction/theme-engine`) ›
  `GestureHandlerRootView` › `SafeAreaProvider` › `MJProviderRoot` › (`StatusBar` +
  `PushNotificationsBoot` + `OfflineQueueBoot` + `AppLockGate` › **`BootGate`** ›
  (`UpdateBanner` + `Stack`, headerless, `slide_from_right`)).
- **Data:** `MJProviderRoot` owns the MJ auth/connection lifecycle exposed via `useMJ()`;
  `ReadExpoStampedMobileBrandConfig()` hydrates initial brand tokens before first paint.

### `src/boot/BootGate.tsx` — Cold-launch auth gate *(wraps stack, not a route)*
- **Purpose:** replaces the former `app/index.tsx` route so cold launches never race the user's
  first tab press. Routes unauthenticated launches to `/login` once provider state resolves.

### `app/(tabs)/_layout.tsx` — Tab bar shell *(not a screen)*
- **Tabs (4):**
  - `(home)` — **Home** (`testID: tab-home`)
  - `(chats)` — **Chats** (`testID: tab-chats`)
  - `(apps)` — **Apps** (`testID: tab-apps`)
  - `(you)` — **You** (`testID: tab-you`)
- **Behavior:** Hides tab bar on Android keyboard so it never overlaps the chat composer.

---

## Auth

### `app/login.tsx` — Login — `/login`
- **Purpose:** authenticate and hand tokens to the MJ provider; gates the app.
- **Data:** `useMJ()` (`bootWithAuth0Tokens`, `bootWithMsalTokens`, `setDevToken`, `status`,
  `error`), `useAuth0Auth()`, `useMsalAuth()`, `UseTheme()` (`BrandDisplayName`, `ActiveLogoUrl`).
- **Key components:** `LoginScreen`, `DevTokenSheet` (paste-JWT modal → `setDevToken`, stored via
  `expo-secure-store`).
- **Interactions:** Continue with Auth0 (primary), Continue with Microsoft (secondary), Developer
  options (tertiary); on `ready` navigates into the tab shell.
- **Mockup:** `login.html`.

---

## Home tab — `app/(tabs)/(home)/`

### `app/(tabs)/(home)/index.tsx` — Home — `/`
- **Purpose:** landing hub answering what the app offers without running heavy dashboard queries.
- **Data:** `Metadata().CurrentUser`, `useConversations()` (top 3 non-empty recent threads),
  `useAgents()` (top 6 agents), `LoadUserApplications()`.
- **Interactions:** "New conversation" → `/new-conversation`, "Talk" (`testID: home-talk-button`) →
  `/voice-mode`, pull-to-refresh, quick links to recent chats, agents, Explorer, and apps.

### `app/(tabs)/(home)/artifacts/[id].tsx` — Artifact dock — `/artifacts/:id`
- **Route param:** `id` is the **conversation** id.
- **Purpose:** list all artifacts in a conversation, filterable by agent or type.
- **Data:** `useConversationArtifacts(id)` → `LoadConversationArtifacts`.
- **Interactions:** filter row; tap card → `/artifact/[id]`.
- **Mockup:** `artifacts-dock-open.html`.

### `app/(tabs)/(home)/artifact/[id].tsx` — Artifact detail — `/artifact/:id`
- **Route param:** `id` is the **artifact** id.
- **Purpose:** render one artifact by classified `kind` (json-table / json / markdown / html /
  chart / code / text / interactive via sandboxed `DomComponentHost` WebView).
- **Data:** `useArtifact(id)` → `LoadArtifact`.
- **Interactions:** back → `router.back()`; mic → `/voice-mode`.
- **Mockup:** `artifact-detail.html`.

### Data Explorer — `app/(tabs)/(home)/explorer/`

> Distinction: **entity/query lists come from in-memory `Metadata`; records come from `RunView`;
> saved queries execute via `RunQuery`; single records/dashboards/artifacts use `GetEntityObject` +
> `Load`.**

- **`explorer/index.tsx` — `/explorer`** — Hub with navigation tiles (Entities / Queries /
  Dashboards) and live counts.
- **`explorer/entities.tsx` — `/explorer/entities`** — Searchable entity picker backed by
  permission-scoped `Metadata.Entities`.
- **`explorer/entity/[name].tsx` — `/explorer/entity/:name`** — Card list of records for the
  chosen entity with narrowed `RunView` field projection, pull-to-refresh, and agent FAB.
- **`explorer/record/[id].tsx` — `/explorer/record/:id`** — Read-only hero card + key/value fields
  (`id` + `entity` params); links to Edit and "Ask about this entity".
- **`explorer/record/[id]/edit.tsx` — `/explorer/record/:id/edit`** — Editable sibling of record
  detail using `useRecordEditor(entity, id)` → `src/data/services/record-edit.ts`, `RecordForm`,
  and `OfflineQueueBadge`. Validates via `BaseEntity.Validate()` and persists via `Save()`.
- **`explorer/queries.tsx` — `/explorer/queries`** — Searchable picker over approved saved queries.
- **`explorer/query/[id].tsx` — `/explorer/query/:id`** — Executes a saved query via `RunQuery`
  with retry and "Ask Agent about these results".
- **`explorer/dashboards.tsx` — `/explorer/dashboards`** — Dashboard picker (`MJ: Dashboards`),
  including entry point to compose a new Config dashboard.
- **`explorer/dashboard/new.tsx` — `/explorer/dashboard/new`** — Mobile Config dashboard composer:
  picks approved saved queries and artifacts (`Query`, `Artifact`, or `Interactive` chips) and
  writes a standard Golden Layout JSON dashboard.
- **`explorer/dashboard/[id].tsx` — `/explorer/dashboard/:id`** — Renders a dashboard's parts
  (`QueryPart`, `ArtifactPart`, `DesktopOnlyPart`) with "Open on desktop" fallback for code parts.

---

## Chats tab — `app/(tabs)/(chats)/`

### `app/(tabs)/(chats)/conversations.tsx` — Conversation list — `/conversations`
- **Purpose:** lists conversations grouped by recency (Pinned / Today / Yesterday / Earlier) with
  agent avatar stacks, snippet, live indicator, and message count.
- **Data:** `useConversations()` → `LoadConversations`.
- **Interactions:** pull-to-refresh, New conversation → `/new-conversation`, row tap → `/chat/[id]`.
- **Mockup:** `conversation-list.html`.

### `app/(tabs)/(chats)/chat/[id].tsx` — Chat thread — `/chat/:id`
- **Purpose:** render a conversation + composer and drive send → agent-run → reply. Accepts
  optional `?autosend=<text>`.
- **Data:** `useConversation(id)`, `useConversations()`, `AdaptConversation` /
  `AdaptConversationToSummary`, live WebSocket completion updates via `@memberjunction/conversations-runtime`.
- **Composer:** `@` agents/people, `#` records/queries, `/` skills via `MentionAutocomplete`;
  supports attachments (camera, photo library, Files) and voice button → `/voice-mode`.
- **Extending:** see [`src/chat/README.md`](../src/chat/README.md) for props, events, and slots.
- **Mockup:** `chat-thread.html`.

### `app/new-conversation.tsx` — New conversation — `/new-conversation` *(root stack modal/screen)*
- **Purpose:** compose the first message, pick an agent, create the conversation, and hand off to
  `/chat/[id]?autosend=<text>`.
- **Mockup:** `new-conversation.html`.

### `app/voice-mode.tsx` — Voice mode & MJ Meet — `/voice-mode` *(root stack takeover)*
- **Purpose:** Fullscreen realtime voice and MJ Meet room screen backed by `@livekit/react-native`,
  `@memberjunction/livekit-room-core`, and `@memberjunction/mj-livekit-core` (`MJLiveKitSessionBinding`),
  with an animated orb, ripples, an amplitude-driven waveform, optional Meet video grid (`MeetVideoGrid`),
  and live `lk.transcription` captions. Supports every server-bridged RealtimeBridge voice provider
  (OpenAI Realtime, Gemini Live, Grok Voice, ElevenLabs, AssemblyAI, etc.) and multi-person + agent
  MJ Meet rooms (`?mode=join&roomName=...`).
- **Data:** `MobileVoiceSession` orchestrates `MJLiveKitSessionBinding` (`StartAgentRoomSession` /
  `MintClientToken`) and `LiveKitRoomController`, publishing live captions, agent states
  (`listening`/`thinking`/`speaking`), participant roster, and model/voice metadata. When opened from
  a chat (`?conversationId=...`), the ID is forwarded to `StartLiveKitAgentRoomSession`, verified for
  caller ownership server-side, and used for both conversation context and finalized transcript
  persistence into that conversation (via `CreateBridgeSessionTranscriptSink`).
- **Interactions:** Mute/unmute microphone, speaker/earpiece audio route toggle, `pref.voiceResponses`
  spoken-audio toggle (synced via `UserInfoEngine`), agent picker (1:1 mode), optional camera toggle
  (Meet mode), agent-initiated L0 call control over `mj.callControl` (`EndVoiceCall`, `StopCamera`,
  `StopScreenShare` — honoring only server-originated or agent-bot packets), and hang up
  (`router.back()` tears down the LiveKit room, server bridge, and native `AudioSession`). (The dark
  background colors here are intentionally static, an allowed design-token exception for the
  immersive surface.)
- **Mockup:** `voice-mode.html`.

---

## Apps tab — `app/(tabs)/(apps)/`

### `app/(tabs)/(apps)/apps.tsx` — Application launcher — `/apps`
- **Purpose:** lists active `MJ: Applications` authorized for the signed-in user via
  `LoadUserApplications()`, gated on provider readiness for safe deep links.

### `app/(tabs)/(apps)/apps/[appId].tsx` — Application shell — `/apps/:appId`
- **Purpose:** resolves `Custom` nav items by `DriverClass` and generic nav items by
  `ResourceType` through `ResolveMobileResource()` (`MJGlobal.ClassFactory` against
  `BaseMobileResource`). Renders an "Open on desktop" card for unregistered items.

---

## You tab — `app/(tabs)/(you)/`

### `app/(tabs)/(you)/profile.tsx` — Profile & settings — `/profile`
- **Purpose:** identity, ThemeEngine appearance toggle, `UserInfoEngine`-synced preferences
  (default agent, appearance, voice responses), device push notification & Face ID toggles,
  connected workspace URL (copyable), dynamic app version footer (`FormatAppVersionFooter`), and
  sign-out.
- **Mockup:** `profile.html`.

---

## Dev harnesses *(not linked in production navigation)*

### `app/devchat.tsx` — `/devchat`
Deep-link-only QA harness: waits for `ready`, creates a `'Markdown demo'` conversation, and
redirects to `/chat/[id]?autosend=<prompt>`.

### `app/interactive-demo.tsx` — `/interactive-demo`
Deep-link-only interactive component harness rendering a sample stateful `DemoCounter` spec through
`ComponentRenderer` (sandboxed `DomComponentHost` WebView).

### `app/markdown-preview.tsx` — `/markdown-preview`
Deep-link-only on-device render showcase (no auth/backend) exercising `MarkdownView`, `Chart`, and
`HtmlRenderer` with static fixtures.
