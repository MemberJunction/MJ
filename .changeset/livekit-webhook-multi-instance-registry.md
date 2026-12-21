---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/livekit-room-server": minor
"@memberjunction/server": minor
"@memberjunction/telephony-adapters": minor
---

Add generic signed LiveKit webhook route (`ApiRoute('/livekit/webhook')`), idempotent `egress_ended` recording registration, Redis and LiveKit Egress Docker Compose stack parity, dual-DB `LiveKitRoomRegistry` optimistic CAS coordination across MJAPI instances, compact `mj.turn` participant attribute pushes, and cross-instance `StopLiveKitAgentRoomSession` authorization enforcement.
