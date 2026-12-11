# Realtime Co-Agent & Meet — Plans Index

This folder holds the **forward-looking** realtime plans. Everything that has shipped has been moved to [`../complete/realtime/`](../complete/realtime/) so this folder stays a clean "what to do next."

_Last curated: 2026-12-10._

---

## 👉 Start here

- **[`mj-meet-zoom-parity-plan.md`](mj-meet-zoom-parity-plan.md)** — **Master SWF Plan (PR `#7041`):** turning **MJ Meet** into a world-class daily-driver replacement for regular **Zoom Meetings** (excluding Webinars), covering LiveKit Protocol Foundation (`Phase 0`), Adaptive A/V & Explorer Floating PiP (`Phase 1`), Screen Share Annotations/Chat/Captions (`Phase 2`), External Guests/Waiting Room/Host Security/Calendar & `MJMeetProvider` (`Phase 3`), Multi-Segment Egress Recording & Replay Hub (`Phase 4`), and Native Live Call Agent / Notetaker Bridge + Polls/Breakout Rooms (`Phase 5`).
- **[`realtime-session-lifecycle-and-followups.md`](realtime-session-lifecycle-and-followups.md)** — canonical co-agent lifecycle status + remaining multi-agent echo damper (`3+` agents) and Gemini live-validation follow-ups.

### Current state, in one paragraph
The realtime co-agent stack (1:1 voice + server-bridged meetings) is shipped and live-tested on LiveKit. Multi-agent rooms run **free-for-all** (every agent hears the room and self-organizes via VAD + auto-response + barge-in); an optional LLM **turn moderator** exists but is **OFF by default** (`MJ_REALTIME_MODERATOR_MODE=on`). The Meet app has a landing (new/join/history), Zoom-style **End vs. Leave**, server-side room teardown, a diarization-aware cost-leak fix (no stranded billable sessions), and verbose-gated diagnostics.

### The #1 open problem
**Free-for-all degrades at 3+ agents** — agents transcribe each other and spiral into echo/farewell loops. The intended fix is a **diarized peer-echo damper** (don't auto-respond to a turn whose speaker is another `agent-…`), NOT the moderator/router. See "Next steps → 1" in the roadmap.

---

## Active plans in this folder

| Doc | What it is |
|---|---|
| [`realtime-long-call-reconnects-plan.md`](realtime-long-call-reconnects-plan.md) | **Generic long-call reconnects in core MJ Realtime (#6460)** — architecture & implementation plan (`BaseRealtimeModel`, `BaseRealtimeSession`, `BaseRealtimeClient`, `RefreshRealtimeClientSessionToken`, 3-layer duration cascade, native continue vs. `RealtimeConversationMemory` seed across Gemini, Vertex, xAI, OpenAI, and ElevenLabs). Companion codebase trace, live probe logs, and claim ledger in [`realtime-long-call-reconnects-research.md`](realtime-long-call-reconnects-research.md) — implemented in #6462. |
| [`bridges-and-widget/`](bridges-and-widget/) | **Execution program** — finish the architecture's edges: a droppable public **web widget** (text+voice) and the **vendor SDK bindings** (telephony first, then Teams/Slack). Per-stream docs with verified signatures, phased tasks, and acceptance criteria; written for handoff. |
| [`realtime-session-lifecycle-and-followups.md`](realtime-session-lifecycle-and-followups.md) | **The roadmap.** Shipped log + prioritized next steps. |
| [`realtime-bridges-architecture.md`](realtime-bridges-architecture.md) | Master bridge architecture (Zoom/Teams/Webex/telephony). Phase 0/1 shipped, Phase 2+ planned. |
| [`multi-party-and-meeting-bridge.md`](multi-party-and-meeting-bridge.md) | Proposal: meeting platforms as the shared media plane (future). |
| [`native-marketplace-apps.md`](native-marketplace-apps.md) | Phase 9 design — per-platform marketplace shims (future, no engine code). |
| [`livekit-worker-model-transport.md`](livekit-worker-model-transport.md) | Deferred Phase 2 design: model WebSocket transport in the media worker. Build only if Meet telemetry shows inbound gaps over 30 ms. |
| [`mj-meet-zoom-parity-plan.md`](mj-meet-zoom-parity-plan.md) | **MJ Meet — Regular Zoom Meetings Replacement (Master SWF Plan, PR `#7041`)** — full reality audit against `next`, L0–L3 UI architecture, guest/Waiting Room security model, dual-DB schema plan, dependency-ordered Phases 0–5 (`Tier 1 MVP` vs `Tier 2`), and open tradeoff recommendations. |
| [`livekit-capability-adoption.md`](livekit-capability-adoption.md) | **Phase 0 Technical Spec: Getting More Out of LiveKit** — verified `next` protocol/multi-instance/webhook/control defects (`F1`–`F24`), `lk.*`/`mj.*` wire registry, `rtc-node` + worker IPC seams, `lk.transcription`/`lk.agent.state`, Contact Center audio egress & supervisor barge, and rejected LiveKit features. |
| [`livekit-recording-governance.md`](livekit-recording-governance.md) | Governed recording roadmap (basic control shipped; governance future). |
| [`gemini-meeting-live-test-runbook.md`](gemini-meeting-live-test-runbook.md) | Runbook for the pending Gemini meeting-mode live validation (Next steps → 2). |
| [`channels-v2/`](channels-v2/) | Build plan: the full channel (widget) contract, channel scoping, unified `ContextTool` dispatch, the Interactive Component (ComponentSpec) channel, multi-source visual perception with an "agent can see" chip, generic session events + mid-session identity verification, and the embeddable `<mj-realtime-widget>` element. |
| [`resources-channel/`](resources-channel/) | Design proposal: a realtime "Resources" channel + multi-channel layout (no code). |
| [`mockups/`](mockups/) | UX mockups (design assets). |

## Shipped (archived under `../complete/realtime/`)

- `realtime-core-host-convergence.md` — Phase 1+2: one shared session producer + the long-lived bridged-session runtime.
- `multi-agent-meeting-turn-taking.md` — the 2a "hear everything, speak when addressed" MVP (**superseded** by the free-for-all decision).
- `native-bridge-buildout-plan.md` — LiveKit native media buildout (code-complete + live-tested).
- `livekit-live-test-plan.md`, `livekit-room-testing.md`, `bridge-and-screenshare-testing-audit.md` — test plans/runbooks (executed).
- `computer-use-remote-browser-blend.md` — goal-driven browser control (implemented).
- `whiteboard-agent-widget-interaction.md` — realtime agents inspect, operate and persist live whiteboard HTML widgets (as-built record; original plan #5716).

## Reference guides (not plans)

The durable architecture docs live in [`/guides/`](../../guides/): `REALTIME_CO_AGENTS_GUIDE.md`, `REALTIME_BRIDGES_GUIDE.md`, `REMOTE_BROWSER_GUIDE.md`, `CONVERSATIONS_UX_STACK_GUIDE.md`.
