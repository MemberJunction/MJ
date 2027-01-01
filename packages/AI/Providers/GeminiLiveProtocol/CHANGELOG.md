# @memberjunction/ai-gemini-live-protocol

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [84c62db]
  - @memberjunction/ai@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- Updated dependencies [7e0a44c]
- Updated dependencies [60cb5c3]
- Updated dependencies [37c534b]
- Updated dependencies [f185101]
- Updated dependencies [4af179c]
- Updated dependencies [5ff32e5]
- Updated dependencies [64b76a9]
- Updated dependencies [0d53669]
  - @memberjunction/ai@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [567e89a]
- Updated dependencies [15b8d88]
- Updated dependencies [f122ec3]
  - @memberjunction/ai@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 23a7a6c: Prefer Gemini Live 1 for automatic realtime voice calls when a Google credential is available. Keep existing agent preferences and avatar routing, and offer Gemini Live Duplex 1 in the voice model picker. Live 1 supports typed and spoken turns. Duplex 1 lets both speakers talk at once and supports camera or screen input, overlapping captions and asynchronous tool calls.

  Share realtime transcript and usage handling in AI Core. Keep Gemini Duplex and GPT Live event processing in separate browser-safe provider packages used by the browser and server drivers.

  Keep an active voice call accessible outside Chat with a movable timer. Expand opens the floating controls. Minimize preserves the call, and ending it restores the usual chat button. Users can also minimize the screen share preview while continuing to share.

  During guided tours, check the current MJ view at each stop and offer screen sharing once when the call supports it. The user chooses what to share.

  Let agents find and open saved views directly from Data Explorer Home, including pinned views. Ask for a choice when multiple accessible views share a name.

  While sharing the current Explorer tab in a supported browser, users can separately allow agent navigation, typing in search and filter fields, and scrolling. Control ends when revoked, when the tab is hidden, or when the share changes or ends.

### Patch Changes

- Updated dependencies [e8f3172]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
  - @memberjunction/ai@6.3.0-edge.6
