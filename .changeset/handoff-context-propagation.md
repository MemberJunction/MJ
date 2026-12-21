---
"@memberjunction/livekit-room-server": patch
"@memberjunction/server": patch
"@memberjunction/graphql-dataprovider": patch
---

Add optional non-duplicative `HandoffContext` (`EscalationTrigger`, `Verified`, `PersonID`, `OrganizationID`, `ConversationID`) with a deterministic runtime guard rejecting raw transcript arrays, and propagate it additively through `RoomHandoffEngine`, `HandoffOfferRegistry`, `HumanHandoffResolver`, and `GraphQLHandoffClient`.
