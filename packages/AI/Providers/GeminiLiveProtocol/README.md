# Gemini Live protocol

`GeminiDuplexEventProcessor` translates Live Interactions events for the [Gemini server driver](../Gemini/readme.md) and the [browser driver](../../RealtimeClient/README.md).

Create one processor per interaction and pass decoded JSON strings to `Receive`. It delivers audio, transcripts, calls, usage and errors through handlers and returns a lifecycle signal for connection management. Keep it across a provider-requested reconnect so active speakers, pending tools and cumulative usage survive. Each transcript ends independently, including when both speakers talk at once.

Use `ToolResult` to answer one pending call. The static frame encoders handle socket audio, JPEG input and session control. The host owns the interaction credential and decides when to reconnect or end the call.
