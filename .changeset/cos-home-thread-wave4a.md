---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/ai-agents": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/core-actions": patch
"@memberjunction/messaging-adapters": patch
"@memberjunction/telephony-adapters": patch
"@memberjunction/server": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
---

Implement durable per-(user, agent) home threads across server routing, long-running compaction, provenance stamping, GraphQL API, and Explorer UX:
- Add built-in `ConversationDetailSourceType` constants/cache, O(tail) `LoadWindowRowsFromLatestBoundaryFresh`, opt-in `capTailAfterBoundary`, and `[Source: <Type>]` turn attribution in `@memberjunction/core-entities`.
- Validate `AIAgentUserPolicy.HomeConversationID` ownership and non-archived status in `MJAIAgentUserPolicyEntityServer`.
- Add serialized `ResolveOrCreateHomeConversation`, `SetHomeConversation`, and `GetHomeConversation` in `@memberjunction/ai-agents` and expose scope-guarded `HomeConversationResolver` + `GraphQLConversationClient` methods.
- Stamp turn provenance in `AgentRunner.RunAgentInConversation`, `CreateAgentReplyDetail`, and `CreateBridgeSessionTranscriptSink`, switch post-turn compaction to O(tail) boundary reads, and wire `UserRoutineDispatcherDriver`, `ManageMyAgentInstance`, `ScheduleNextAgentWake`, `BaseMessagingAdapter`, `TelephonyCallSessionStarter`, and Explorer `OnStartChatWithAgent` onto durable home threads.
- Add home-thread list/header badges, "Make this my home conversation" actions, "Change home conversation" agent settings selector, thread source filters (`All` / `Only my chats` / `Only proactive items`), and per-turn provenance badges in `@memberjunction/ng-conversations`.
