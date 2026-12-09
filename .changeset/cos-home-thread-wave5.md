---
"@memberjunction/ai-core-plus": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/communication-engine": minor
"@memberjunction/ai-agents": minor
"@memberjunction/messaging-adapters": minor
"@memberjunction/core-actions": minor
"@memberjunction/server": minor
---

Implement Wave 5 inbound communication channels on MJ Comms: fail-closed `/comms/inbound/:providerKey/:credentialId` ingress and `comms.inbound` WorkQueue processing with CTIA SMS STOP/HELP/START compliance, `CommunicationSubscriptionRenewalDriver`, server-guarded endpoint verification (`MJCommunicationEndpointPrincipalEntityServer`) and channel-policy widening protection (`MJAIAgentUserPolicyCommunicationChannelEntityServer`), pluggable `IInboundSenderResolver` routing into the user's home thread, normalized Messaging channel policy enforcement in `BaseMessagingAdapter`, and the governed `Reply To Inbound Message` action.
