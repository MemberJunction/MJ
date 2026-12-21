[Back to AI Framework Overview](../../README.md) | [All Providers](../README.md)

# @memberjunction/ai-gemini

MemberJunction AI provider for Google Gemini models. Provides LLM, image generation, speech-to-text, embedding, decision (Gemini Decisions API) and realtime (Gemini Live) capabilities, supporting Gemini 2.5, Gemini 3, and Flash model families with native multimodal support, thinking/reasoning, and streaming.

## Architecture

```mermaid
graph TD
    A["GeminiLLM<br/>(Chat Provider)"] -->|extends| B["BaseLLM<br/>(@memberjunction/ai)"]
    C["GeminiImageGenerator<br/>(Image Provider)"] -->|extends| D["BaseImageGenerator<br/>(@memberjunction/ai)"]
    A -->|wraps| E["GoogleGenAI<br/>(@google/genai)"]
    C -->|wraps| E
    A -->|provides| F["Chat + Streaming"]
    A -->|provides| G["Thinking/Reasoning<br/>Budget Control"]
    C -->|provides| H["Image Generation<br/>+ Editing + Variations"]
    B -->|registered via| I["@RegisterClass"]
    D -->|registered via| I

    style A fill:#7c5295,stroke:#563a6b,color:#fff
    style C fill:#7c5295,stroke:#563a6b,color:#fff
    style B fill:#2d6a9f,stroke:#1a4971,color:#fff
    style D fill:#2d6a9f,stroke:#1a4971,color:#fff
    style E fill:#2d8659,stroke:#1a5c3a,color:#fff
    style F fill:#b8762f,stroke:#8a5722,color:#fff
    style G fill:#b8762f,stroke:#8a5722,color:#fff
    style H fill:#b8762f,stroke:#8a5722,color:#fff
    style I fill:#b8762f,stroke:#8a5722,color:#fff
```

## Features

### LLM (GeminiLLM)
- **Chat Completions**: Full conversational AI with system instructions
- **Streaming**: Real-time response streaming with chunk processing
- **Thinking/Reasoning**: Configurable thinking budget for Gemini 2.5+ and thinking levels for Gemini 3+
- **Multimodal Input**: Native support for text, images, audio, video, and file inputs
- **Message Alternation**: Automatic handling of Gemini's role alternation requirements
- **Safety Handling**: Detection and reporting of content blocking with detailed safety ratings
- **Effort Level Mapping**: Maps MJ effort levels (1-100) to Gemini thinking budgets (0-24576)

### Image Generation (GeminiImageGenerator)
- **Text-to-Image**: Generate images using Gemini image models
- **Image Editing**: Edit existing images using multimodal context
- **Image Variations**: Create variations of existing images
- **Resolution Control**: Support for sizes up to 8K (7680x4320)
- **Style and Quality**: Configurable style and quality parameters

### Speech-to-Text (GeminiSpeechToText)
- **Multimodal Transcription**: Structured JSON transcription with verbatim text, millisecond-bounded `SpeechTranscriptSegment` output, and `DurationSeconds`
- **Cloud Speaker Diarization**: Optional speaker attribution (`Diarize: true`, `SpeakerCountHint`) reporting `DiarizationMethod: 'CloudDiarization'`
- **Inline & Large Recordings**: Sends payloads up to 18 MiB inline and uploads larger recordings through the Gemini Files API with automatic cleanup
- **Environment Variable / Credentials**: Uses MJ Platform Credentials bound to the Google vendor/model (`{"apiKey":"..."}`) or `AI_VENDOR_API_KEY__GeminiSpeechToText`

### Embeddings (GeminiEmbedding)
- **Multimodal Embeddings**: Map text, images, video, audio, and PDF into one shared 3072-dimensional vector space
- **Cross-Modal Retrieval**: Embed text and media together so a text query can match an image, audio, or video
- **Text and Batch**: Single and batch text embedding

### Realtime (GeminiRealtime)
- **Gemini Live sessions** on the Gemini Developer API: server-side sessions and browser sessions minted with an ephemeral token
- **Per-model, per-endpoint profiles**: what each Live model accepts, and what it renders on each endpoint
- **Live avatars** where the endpoint renders them (Gemini Enterprise, through `@memberjunction/ai-vertex`'s `GeminiEnterpriseRealtime`)
- **Video in**: camera and screen frames as JPEG at the model's rate
- **Session resumption** and default context-window compression
- **The relay pieces** MJAPI's realtime relay uses: the setup writer and the frame policy

See [Gemini Live (realtime)](#gemini-live-realtime) below.

### Decisions (GeminiDecision)
- **Typed answers, not text**: answers Likelihood, Choice and Score questions through the Gemini Decisions API with Gemini Decision 1 (`gemini-decision-1`) and Gemini Decision 2 (`gemini-decision-2`)
- **One forward pass**: up to 1,000 questions about one shared input (up to 262,144 tokens), with a probability for every option or level
- **Input tokens only**: no output tokens are billed

See [Decisions](#decisions) below.

## Installation

```bash
npm install @memberjunction/ai-gemini
```

## Usage

### Chat Completion

```typescript
import { GeminiLLM } from "@memberjunction/ai-gemini";

const llm = new GeminiLLM("your-google-api-key");

const result = await llm.ChatCompletion({
    model: "gemini-2.5-flash",
    messages: [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: "Explain quantum computing." },
    ],
    temperature: 0.7,
});
```

### Streaming with Thinking

```typescript
const result = await llm.ChatCompletion({
    model: "gemini-2.5-pro",
    messages: [{ role: "user", content: "Solve this math problem step by step." }],
    effortLevel: "75",
    streaming: true,
    streamingCallbacks: {
        OnContent: (content) => process.stdout.write(content),
    },
});

console.log("Thinking:", result.data.choices[0].message.thinking);
```

### Image Generation

```typescript
import { GeminiImageGenerator } from "@memberjunction/ai-gemini";

const generator = new GeminiImageGenerator("your-google-api-key");

const result = await generator.GenerateImage({
    prompt: "A futuristic city at night",
    model: "gemini-nano-banana-3",
    size: "2048x2048",
});
```

### Speech-to-Text

```typescript
import { GeminiSpeechToText } from "@memberjunction/ai-gemini";
import { SpeechToTextParams } from "@memberjunction/ai";

// Accepts a raw Google API key or an MJ Platform Credentials JSON object (`{"apiKey":"..."}`).
// Through AISpeechToTextRunner, set a Google vendor/model credential or `AI_VENDOR_API_KEY__GeminiSpeechToText`.
const stt = new GeminiSpeechToText("your-google-api-key");

const params = new SpeechToTextParams();
params.model = "gemini-3.8-flash";
params.audioData = audioBuffer;
params.fileName = "meeting.wav";
params.Diarize = true;
params.SpeakerCountHint = 2;

const result = await stt.SpeechToText(params);
console.log(result.content, result.Segments, result.DiarizationMethod);
```

### Embeddings

```typescript
import { GeminiEmbedding } from "@memberjunction/ai-gemini";

const embedding = new GeminiEmbedding("your-google-api-key");

// Text (3072-dim vector)
const text = await embedding.EmbedText({ text: "a golden retriever in the snow" });

// Multimodal: text + image fused into ONE vector (cross-modal retrieval)
const multimodal = await embedding.EmbedContent({
    content: [
        { type: "text", content: "product photo:" },
        { type: "image_url", content: "<base64-image>", mimeType: "image/png" },
    ],
});
console.log(multimodal.vector.length); // 3072
```

### Decisions

`GeminiDecision` is a `BaseDecision` driver for the [Gemini Decisions API](https://blog.google/innovation-and-ai/technology/developers-tools/gemini-decisions-api/)
(`POST https://generativelanguage.googleapis.com/v1beta/decisions`). It extends `BaseHostedSystemOneDecision`
from `@memberjunction/ai`, because Gemini's questions and answers are the System One shape the other decision
drivers share: a Likelihood goes out as `noul`, a Choice's options as `criteria: { value: description }`, a
Score's levels as `criteria: [...]`, and the answers come back keyed by question name. What differs is handled
in the driver:

| Gemini | System One | Driver |
|---|---|---|
| `x-goog-api-key` header | bearer token | `GetRequestHeaders` |
| `input` (text or `Content` blocks) | `state` | `BuildRequestBody` sends the state as `input` (an object state as JSON text), or a text block plus one `Content` block per `DecisionParams.Media` item |
| `usage.total_input_tokens` / `total_output_tokens` | `usage.input_tokens` / `output_tokens` | `UnwrapResponse` maps usage; `DoDecide` falls back `ResolvedModel` to the requested model when Google omits `model` |
| `prompt_feedback.block_reason` (no answers) | — | `UnwrapResponse` fails the call with the reason (`BLOCK_REASON_UNSPECIFIED` ignored), allowing failover |
| `400 INVALID_ARGUMENT` or `invalid_request` / `403 PERMISSION_DENIED` | — | `GetHTTPErrorType` pins both to a failover-eligible `ModelError`, so a rejected request or a bad key never ends `Default Decision`'s failover loop; `401` stays a fatal `Authentication` error |

```typescript
import { GeminiDecision } from "@memberjunction/ai-gemini";

const decider = new GeminiDecision("your-google-api-key");
const result = await decider.Decide({
    Model: "gemini-decision-1",
    State: "Breakroom counter check before the 9 AM client meeting: a brown puddle next to the sugar jar.",
    Questions: {
        has_spill: { Kind: "Likelihood", Instructions: "Is there an uncleaned liquid spill on the counter?" },
        next_action: {
            Kind: "Choice",
            Instructions: "Which cleanup action fits the scene?",
            Options: [
                { Value: "wipe_with_cloth", Description: "Small counter spill with a cloth nearby." },
                { Value: "dispatch_janitorial", Description: "Large floor hazard or broken glass." },
                { Value: "ready_for_meeting", Description: "Counter is clean and ready." },
            ],
        },
        severity: {
            Kind: "Score",
            Instructions: "Rate the severity of the counter mess.",
            Levels: ["Clean and ready.", "Minor localized spill.", "Major spill or safety hazard."],
        },
    },
});
```

**Two routes.** The `Gemini Decision 1` model (`metadata/ai-models/.gemini-decision-models.json`, type `Decision`, `PowerRank` 61, $0.10 per million input tokens, $0 output) has two Inference Provider rows:
- **Google** (`GeminiDecision`, `APIName`: `gemini-decision-1`, `Priority`: 2, preferred): takes an `API Key` credential bound to the Google vendor, the model, or its Google row, or `AI_VENDOR_API_KEY__GEMINIDECISION` (note: `AI_VENDOR_API_KEY__GeminiLLM` is keyed to `GeminiLLM` and does not activate `GeminiDecision`). An `API Key with Endpoint` credential (or the constructor's second argument) overrides the endpoint for a gateway. Images, audio, video and PDFs go in `DecisionParams.Media`, which the driver sends as `Content` blocks after the text.
- **OpenRouter** (`OpenRouterDecision` in [`@memberjunction/ai-openrouter`](../OpenRouter/readme.md), `APIName`: `google/gemini-decision-1-20261111`, `Priority`: 1, 262,144-token context): takes an OpenRouter `API Key` credential or `AI_VENDOR_API_KEY__OPENROUTERDECISION` over OpenRouter's System One Decisions endpoint.

**Gemini Decision 2.** `Gemini Decision 2` (same file, `PowerRank` 62, $0.10 per million input tokens, $0 output, released 2026-12-15) is served by the same API and driver. It has one Inference Provider row, **Google** (`GeminiDecision`, `APIName`: `gemini-decision-2`, 262,144 input tokens), which takes the same credentials as Gemini Decision 1's Google row. It has no OpenRouter row yet. Google reports a higher score than Gemini Decision 1 on the Artificial Analysis Decision Index (79 against 66), lower latency (120 to 170 ms), and its largest gains on long-context, rubric-scoring and native multimodal work, at the same price. MJ holds no calibration for it yet.

**As a fallback.** `Gemini Decision 1` is not explicitly bound to `Default Decision` (which tries `Jev` and `LLM Decision` first), so without credentials it is skipped. Because it is an active `Decision` model (`PowerRank` 61, distance 4 from `Default Decision`'s target rank 57), any host with a credential bound to the `Google` vendor (for example, an existing Gemini API key bound at the vendor level) or to `OpenRouter` (or `AI_VENDOR_API_KEY__GEMINIDECISION` / `AI_VENDOR_API_KEY__OPENROUTERDECISION`) includes its matching route in `Default Decision`'s power-matched fallback list when the primary models ahead of it fail. To keep `Default Decision` off a route while retaining the vendor credential for other models, set `Status = 'Inactive'` on that `MJ: AI Model Vendors` row (or bind the credential to the specific models it is meant for rather than the vendor). `Gemini Decision 2` joins the same list the same way, on its Google route, at distance 5 from the target rank, so it comes after Gemini Decision 1. To use it for a task, bind it to that task's decision prompt or name it in an override.

## Thinking Budget / Effort Level

The provider maps MJ effort levels to Gemini's thinking system:

| Effort Level | Gemini 2.5 (Budget) | Gemini 3+ (Level) |
|-------------|---------------------|-------------------|
| 1-5 (Flash only) | 0 (disabled) | MINIMAL |
| 1-33 | 1024-4096 | LOW |
| 34-66 | 4097-12288 | MEDIUM |
| 67-100 | 12289-24576 | HIGH |

## Supported Parameters

| Parameter | Supported | Notes |
|-----------|-----------|-------|
| temperature | Yes | Default 0.5 |
| topP | Yes | Nucleus sampling |
| topK | Yes | Top-K sampling |
| seed | Yes | Deterministic outputs |
| stopSequences | Yes | Custom stop sequences |
| effortLevel | Yes | Maps to thinking budget/level |
| responseFormat | Yes | JSON and text modes |
| streaming | Yes | Real-time streaming |
| frequencyPenalty | No | Not supported by Gemini |
| presencePenalty | No | Not supported by Gemini |
| minP | No | Not supported by Gemini |

## Gemini Live (realtime)

`GeminiRealtime` (`@RegisterClass(BaseRealtimeModel, 'GeminiRealtime')`, key `AI_VENDOR_API_KEY__GeminiRealtime`) runs Gemini Live on the Gemini Developer API. `GeminiEnterpriseRealtime` in `@memberjunction/ai-vertex` extends it for Gemini Enterprise (Vertex AI) and overrides only the endpoint, the credentials and how the browser connects. The realtime architecture is in [the Real-Time Co-Agents Guide](../../../../guides/REALTIME_CO_AGENTS_GUIDE.md); its §12 covers video-capable providers, with Gemini as the reference.

### Choosing a model in Explorer

In Conversations, open **Voice call options** beside the phone button, select an agent, choose **Voice model**, and start the call. The model picker requires the **Realtime: Advanced Session Controls** permission. Both models use the existing `AI_VENDOR_API_KEY__GeminiRealtime` credential and the Google inference vendor. With a usable Google credential, **Auto** prefers Gemini Live 1 for ordinary voice calls. Explicit model choices, agent preferences and avatar routing retain precedence. Choose Gemini Live Duplex 1 explicitly to try full-duplex speech.

- [Gemini Live 1](https://aistudio.google.com/docs/models/gemini-live-1) uses the existing Bidi WebSocket driver. It supports spoken and typed turns. When a connection has to be rebuilt from history, MJ sends one context note with speaker labels because this model rejects model-role history on Bidi.
- [Gemini Live Duplex 1](https://aistudio.google.com/docs/live-api/duplex) uses [Live Interactions](https://aistudio.google.com/docs/live-api/live-interactions). Try speaking while the agent is still talking. The model handles overlapping speech, and tools can run while it speaks. Use voice for questions. The API permits initial context at creation and rejects typed turns, context notes and manual turn controls during a call.

For Duplex, MJAPI creates an interaction with `store: false` and binds the prompt, voice and tools before issuing an interaction-scoped credential. Browsers use WebRTC and server bridges stream 16 kHz PCM over WebSocket, including silence during pauses. Both support JPEG input at one frame per second. A provider drain reconnects to the same interaction. The credential covers at most 20 hours, subject to a shorter host limit.

Google [bills Duplex](https://aistudio.google.com/docs/pricing#gemini-live-duplex-1) for connected time including silence, with additional charges for video and background reasoning. End the call when done. MJ reports cumulative duration and incremental reasoning tokens, but its run cost can omit time or video charges. Use Google's usage report to reconcile billing.

### BidiGenerateContent sessions

- **Server-side** (`StartSession`): the node SDK's `live.connect`, used by bridged meetings and phone calls.
- **Browser** (`CreateClientSession`): an ephemeral token from the `v1alpha` `auth_tokens` API (open within 10 minutes, usable for 30), locking the mask-safe part of the config (`responseModalities`, `speechConfig`, generation parameters, `sessionResumption`) with `liveConnectConstraints`. The system prompt and tools can't be locked in the token; they ride the private `SessionConfig` pact, which the `'gemini'` browser driver applies verbatim. The pact also carries the model's facts on its endpoint (idle signal, tooling, inbound video limits) and, for a granted avatar, an `avatar` block.

Each Bidi session receives its config from `BuildConnectConfig`: AUDIO output, input and output transcription, the system prompt, sliding-window context compression (`DefaultContextWindowCompression`), session resumption (left off a zero-data-retention session), the tools, the neutral `voice` mapped to `speechConfig`, then the open config bag. The model's legality rules, zero data retention and the avatar rule run last, so the bag can't reintroduce what they remove.

**Session length.** Without compression, Google ends a session when its context fills: about 15 minutes for audio and about 2 for audio plus video. With compression on (the default) the server drops the oldest turns. Resumption handles a different limit: one connection lasts about 10 minutes (on Vertex AI, `goAway` came about 9 minutes after a connection opened, with 30 s left), so when Google announces the end (`goAway`) or the socket drops, the session moves to a new connection with Google's resumption handle, server-side and in the browser.

### Model profiles

`src/geminiLiveProfiles.ts` holds what each Live model accepts, as data rather than branches. This table decides legality: no code reads `ModelConfiguration.Realtime.Tooling` or `IdleSignal` for it.

| Model row | Thinking level | Tool scheduling | Idle signal | Video in | Provider default turn coverage |
|---|---|---|---|---|---|
| `gemini-live-duplex-1` | `low`, `medium` (default), `high` | asynchronous only | interaction status | 1 stream, 1 fps | continuous |
| `gemini-live-1` | `minimal` (default) to `high` | blocking and scheduling only at `minimal` | `turnComplete` at `minimal`, `interactionStatus` above | 1 stream, 1 fps | all video |
| `gemini-4-live` | `minimal` (default) to `high` | at `minimal`: yes, blocking allowed. At `low`/`medium`/`high`: no; blocking is an error | `turnComplete` at `minimal`, `interactionStatus` above | 1 stream, 1 fps | all video |
| `gemini-3.8-live-extended-thinking` | `low` / `medium` / `high` (default `medium`) | no; blocking is an error | `interactionStatus` | 1 stream, 1 fps | all video |
| `gemini-3.8-live` | not accepted (thinkingConfig omitted) | yes; blocking allowed | `turnComplete` | 1 stream, 1 fps | all video |
| `gemini-3.1-flash-live` | `minimal` to `high` | no | `turnComplete` | none | audio activity |
| any other model | not sent | no; blocking allowed | `turnComplete` | none | audio activity |

**Thinking level.** On `gemini-live-1` and `gemini-4-live`, tool legality and the idle signal depend on the thinking level the session sends (the row's `DeepThinking` facts). `ResolveGeminiLiveProfile(model, endpoint, thinkingLevel)` applies them at `low`, `medium` and `high`; the driver passes the level the built config sends, so the mint pact, the server session and tool behavior agree with the wire. A server-bridged session on an `interactionStatus` profile holds the turn at `turnComplete` + `IN_PROGRESS` and ends it at `IDLE`, or after `GEMINI_INTERACTION_IDLE_BACKSTOP_MS` (15 s) with no frame, like the browser client.

**Unknown models** get the fallback row, which sends nothing a known model refuses: no thinking level, no `enableAffectiveDialog`. `proactiveAudio: false` is never sent on any model (`gemini-4-live` closes the setup on it).

A model id matches a row only when it is the row's id or a version of it (`-preview…`, `-latest…`, `-exp…` as a whole word, or `-<digit>…`). Any other continuation names another model: `gemini-4-live-translate` and `gemini-3.8-live-extended-thinking` do not inherit `gemini-4-live` or `gemini-3.8-live`. `MJ_GEMINI_LIVE_MODEL_ALIASES` (`<model id>=<known model id>`, comma-separated, read on each resolution) gives a model id the table doesn't know the profile of one it does; the catalog's `APIName` is still what Google is sent.

**Per endpoint.** `ResolveGeminiLiveProfile(model, endpoint, thinkingLevel?)` resolves a row for `'developer'` (the default) or `'enterprise'`, adding:

- what the model renders there (`GEMINI_LIVE_ENDPOINT_OVERLAYS`): `SupportsAvatarOutput`, `AvatarOutputEncoding`, `AvatarAudioMuxed`. Only `gemini-3.8-live` on Gemini Enterprise renders a live avatar (`video/mp4; codecs="avc1.42c01f, mp4a.40.2"`, voice inside the MP4). An overlay matches one row exactly, so Extended Thinking never inherits it. On the Developer API, `gemini-3.8-live` refuses every avatar field and returns audio for a VIDEO request.
- what the endpoint accepts whatever the model (`GEMINI_LIVE_ENDPOINT_PROFILES`): `AcceptedTurnCoverages`. The Developer API accepts `audioActivityOnly` and `audioActivityAndAllVideo`; Gemini Enterprise accepts only `audioActivityOnly` (Vertex AI closes the setup on `TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO`).

**Turn coverage** is stated on every session, never inherited: the catalog's `Realtime.TurnDetection.Coverage` when the endpoint accepts it, else `audioActivityOnly` with one log line naming what was asked for and what was sent; `audioActivityOnly` when nothing is configured. The Google rows of Gemini 3.8 Live and Extended Thinking ask for all video; the Vertex AI row of Gemini 3.8 Live asks for `audioActivityOnly`.

### Live avatars

`BuildConnectConfig` applies the session's avatar request (`RealtimeSessionParams.Avatar`) last:

- **Granted** where the profile renders avatars: the VIDEO response modality and `avatarConfig.avatarName`, with `videoBitrateBps` from `MJ_GEMINI_AVATAR_VIDEO_BITRATE_BPS` (2,000,000 when unset; `0` leaves the field out and lets Google choose; anything else logs once and uses the default). The variable is read each time a config is built, so a restart applies it to browser mints, the relay's setup and server-side sessions.
- **Refused** anywhere else, with one log line and an audio-only session: `endpoint` (the model renders none here), `custom-disabled`, `unknown-avatar`, and on a server-side session whose host doesn't publish video into a room (`Delivery` other than `'room'`), `bridged`. A VIDEO modality or `avatarConfig` from the config bag is removed: an avatar comes only from the avatar request.
- The mint returns the decision as `ClientRealtimeSessionConfig.AvatarStatus`; a server-side session reports it as `IRealtimeSession.AvatarStatus`.

**A server-side avatar** (a meeting bot that publishes it, `Delivery: 'room'`) sends the model's MP4 pieces to the host as `RealtimeVideoFrame`s through `OnVideoFrame` (`src/geminiBridgedAvatar.ts`). A part that opens with an MP4 box is a piece of the avatar whatever MIME type it names; a `video/*` part that isn't MP4 is dropped and reported once; PCM plays as the voice only while the turn has no video yet (the MP4 carries the voice); any other part is dropped and reported once. From `interrupted` until that turn's `turnComplete`, media parts are dropped. The seconds of video generated in a turn go to `OnUsage` (`OutputTokenDetails.VideoSeconds`) at the turn's end; video after `generationComplete` is forwarded but not counted.

### Usage

Each `usageMetadata` Google sends becomes one `OnUsage` update: the prompt and response token counts, and their per-modality split (`TEXT`, `AUDIO`, `IMAGE`, `VIDEO` into `TextTokens`, `AudioTokens`, `ImageTokens`, `VideoTokens`). Google reports usage per turn, not as running totals, so consumers add the updates up. A generated avatar's tokens arrive as the response's VIDEO.

### The relay pieces

A browser session on Gemini Enterprise runs through MJAPI's realtime relay (see `@memberjunction/ai-vertex`). This package provides the Gemini half:

- **`BuildGeminiLiveSetup(target, config)`** writes the Live `setup` message from a connect config the way `@google/genai` would inside `live.connect`, for both endpoints (`GeminiLiveSetupTarget`: `Endpoint`, `Model`, `Project`, `Location`, or `UsesApiKey` for an API key on Google's global route). A key the SDK would refuse on an endpoint is left out and named in one log line. A parity test runs the installed SDK's `live.connect` against a local socket in both modes and compares, which catches a mapping an SDK upgrade changes. `BuildGeminiLiveModelPath(target)` writes the model's resource name (`models/<id>`, `projects/<p>/locations/<l>/publishers/google/models/<id>`, or `publishers/google/models/<id>` on the API-key global route).
- **`GeminiLiveRelayPolicy`** is the relay's frame policy (`IRealtimeRelayPolicy`): every upstream connection opens with the server's setup and the headers `UpstreamHeaders` mints for it; from the browser's own setup it reads only a resumption handle and a request for audio only (a downgrade, never an upgrade); after that it forwards only `realtimeInput` (audio, video, text, activity markers), `clientContent` whose turns are all `user`, and `toolResponse`, with known keys and media types only, and drops everything else under a short label the relay counts. It finds resumption handles in server frames with a byte search before any parse. Widening what passes lets a browser change the agent mid-session, so any widening is a security change.

## Class Registration

- `GeminiLLM` -- Registered via `@RegisterClass(BaseLLM, 'GeminiLLM')`
- `GeminiImageGenerator` -- Registered via `@RegisterClass(BaseImageGenerator, 'GeminiImageGenerator')`
- `GeminiEmbedding` -- Registered via `@RegisterClass(BaseEmbeddings, 'GeminiEmbedding')`
- `GeminiRealtime` -- Registered via `@RegisterClass(BaseRealtimeModel, 'GeminiRealtime')`
- `GeminiDecision` -- Registered via `@RegisterClass(BaseDecision, 'GeminiDecision')`
- `GeminiSpeechToText` -- Registered via `@RegisterClass(BaseSpeechToText, 'GeminiSpeechToText')`

## Dependencies

- `@memberjunction/ai` - Core AI abstractions
- `@memberjunction/global` - Class registration
- `@google/genai` - Google GenAI SDK
