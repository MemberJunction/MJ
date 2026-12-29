# OpenAI Live protocol

`OpenAILiveEventProcessor` translates GPT Live events for the [OpenAI server driver](../OpenAI/readme.md) and the [browser driver](../../RealtimeClient/README.md). It has no transport or SDK dependencies.

Pass decoded JSON strings to `Receive`. This adapter finishes pending speech when the other speaker starts, recognizes nested Responses events and correlates function calls. The host can finish assistant speech after local playback drains or discard it on cancellation. End the tool batch when the host has processed all results.

Session reports provide elapsed time. Completed responses carry token increments. The usage handler identifies the source so each transport can apply its own accounting rules without counting replayed response IDs twice.
