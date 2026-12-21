# @memberjunction/desktop-app

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [d30efd8]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
  - @memberjunction/react-runtime@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ui-primitives-core@6.3.0-edge.6
  - @memberjunction/interactive-component-types@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [0d6674c]
- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [7ba0ca6]
- Updated dependencies [529da2b]
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/ui-primitives-core@6.3.0-edge.5
  - @memberjunction/interactive-component-types@6.3.0-edge.5
  - @memberjunction/react-runtime@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 0a2afc0: Add Workstream D normalized transcript and pluggable Notetaker runtime (Wave 7): diarized `BaseSpeechToText` / `AISpeechToTextRunner` with OpenAI diarization and `LocalWhisperSpeechToText` driver + benchmark, `BaseNotetaker` / `StandardNotetaker` with mandatory disclosure enforcement, dual-track `MJOPUS1` shard assembly and immediate default retention purge, `NotetakerArtifactPermissionDelegate`, `NotetakerAudioRetentionJanitorDriver` (shipped Disabled), `DesktopNotetakerController` (menu-bar/tray pulse, floating scratchpad HUD, global shortcut, meeting-start notifications, `mj://notetaker/:sessionId` deep links, `ElectronAudioCaptureHost`), `MobileNotetakerController` + `EncryptedOfflineShardQueue`, and `NotetakerBrowserCaptureSession`.

### Patch Changes

- Updated dependencies [eb13b92]
- Updated dependencies [bf49056]
- Updated dependencies [51ad63a]
  - @memberjunction/ui-primitives-core@6.3.0-edge.4
  - @memberjunction/interactive-component-types@6.3.0-edge.4
  - @memberjunction/react-runtime@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- 9685192: Add the `@memberjunction/desktop-app` Electron shell package implementing offline `app://` P7 asset delivery, frozen preload `#5257` iframe sandbox isolation, `safeStorage` PKCE authentication, P18 auto-updates with workspace state restoration, global quick summon shortcuts, `mj://` deep links, Tray Card Grid popover, Tier 1 Pinned Desktop Widgets, and an interactive preview harness.
- 775b9f0: Add the Electron main-process IPC router (`RegisterDesktopIpcHandlers`), dynamically bound `electron-main.ts` and `electron-preload.ts` runtime entrypoints, and cross-platform `scripts/launch-electron.mjs` launcher with strict payload validation, offline `app://mj-libs` SRI asset protocol registration, and `#5257` opaque-origin iframe preload exclusion.
- Updated dependencies [00cb061]
- Updated dependencies [839ee11]
- Updated dependencies [ac297da]
- Updated dependencies [ab313db]
- Updated dependencies [f386d68]
- Updated dependencies [59ab658]
- Updated dependencies [a8b1649]
- Updated dependencies [70f63ab]
- Updated dependencies [7f9fcb8]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ui-primitives-core@6.3.0-edge.3
  - @memberjunction/interactive-component-types@6.3.0-edge.3
  - @memberjunction/react-runtime@6.3.0-edge.3
