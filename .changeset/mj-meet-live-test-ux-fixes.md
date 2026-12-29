---
"@memberjunction/ng-livekit-room": patch
"@memberjunction/ng-mj-livekit-room": patch
"@memberjunction/ng-explorer-core": patch
---

MJ Meet live-test fixes: starting a meeting with an AI agent now sends the Realtime co-agent as `AgentID` (fixes "An AgentID is required to start an agent room session"); the in-room "AI Agents" panel is available in every live meeting (not only agent rooms) with a searchable add picker; Meet Home's native agent `<select>` is replaced by the new searchable `mj-meet-agent-picker`; the Devices / Layout popovers paint above the floating Share / Annotations toolbar; the invitation link shows as a compact floating toast with Copy Link instead of a banner with the raw tokenized URL; and the room header shows the meeting's title instead of its `mj-mtg-<uuid>` room name.
