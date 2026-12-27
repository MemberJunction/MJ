# Conversations UX Stack Guide

> **Part of the UI guide set.** The conversations stack is a worked example of the same layering: a framework-neutral runtime with an Angular widget on top. For the big picture (the layers, choosing where UI lives, and why), start with [Building UI on MemberJunction](BUILDING_UI_ON_MJ.md) ([illustrated edition](https://docs.memberjunction.org/v6/building-ui/)).

How MemberJunction's conversational AI surfaces are layered — orchestration
logic in a pure-TS runtime, Angular widget on top, your app on top of that —
so the same conversation engine drives a corner overlay, a full-page Chat
workspace, an embedded cockpit, **and** a future React/Vue/Node consumer
without forking.

> **TL;DR** — `@memberjunction/conversations-runtime` is a framework-agnostic
> singleton that handles agent dispatch, default-agent resolution, mentions,
> bridge state, streaming, client tools, and sessions observability.
> `@memberjunction/ng-conversations` (Angular widget) is one consumer; non-Angular
> hosts (React, Vue, Node) are also intended consumers and get the same engine.
> Hosts wire UI concerns through small **adapter** interfaces. Customize the
> widget via **slots** + Before/After **events** + `--mj-chat-*` **tokens** —
> no fork required.

---

## 1. The big picture

```
┌─ Layer 4   Your app                                                    (consumer code)
│            <mj-conversation-chat-area> + slots + event handlers + tokens
│            OR React/Vue/Node consumer driving ConversationsRuntime directly
├─ Layer 3   @memberjunction/ng-conversations                            (Angular widget)
│            chat-area / message-list / message-item / overlay /
│            realtime overlay / 8 slots + ChatSlotDirective /
│            ConversationsRuntimeBootstrap (registers adapters into runtime)
├─ Layer 2   @memberjunction/conversations-runtime  ★ pure TS, zero UX deps
│            ConversationsRuntime singleton (BaseEngine + @RegisterForStartup)
│            ├── Mentions · Bridge · AgentRunner · Streaming
│            ├── DefaultAgent · Tools · Sessions
│            └── Adapter slots: Notification · ActiveTaskTracker · Sessions
└─ Layer 1   @memberjunction/core-entities + @memberjunction/ai-agent-client
             ConversationEngine (data CRUD) · ApplicationSettingEngine ·
             AIEngineBase · AgentClientSession · ClientToolRegistry
```

**Layering rule:** any non-Angular JavaScript host (React, Vue, Node workers,
CLI tools, server-side jobs, test harnesses) consumes Layer 2 directly. The
Angular widget IS one consumer of the runtime — not its parent or owner.

---

## 2. Why a runtime?

Before the split, every orchestration concern lived inside
`@memberjunction/ng-conversations` as `@Injectable()` services intermixed
with components. Three real costs:

| Cost | Symptom |
|---|---|
| **Non-Angular consumers had to fork.** | React/Vue apps that wanted MJ's conversation engine could only get it by importing the Angular widget — which pulled in `@angular/core`, the MJ UI component kit, ag-Grid, Markdown rendering, and a dozen UI deps they didn't need. |
| **Headless test harnesses had to mock Angular DI.** | Server-side tests of "send a message → agent replies" needed a fake `MJNotificationService`, `ActiveTasksService`, etc. just to call `processMessage`. |
| **Default-agent logic was duplicated.** | The string `'Sage'` appeared in 3 files as a `.find()` lookup. Adding a per-app default required touching all 3. |

The runtime addresses all three by being framework-agnostic with **adapter
interfaces** for the UI concerns the host owns (notifications, active-task
tracking, sessions).

---

## 3. When to use each layer

| You're building... | Use |
|---|---|
| An Angular app with a chat overlay or workspace, possibly customized | **Layer 3** (`<mj-conversation-chat-area>`) — slots + events + tokens |
| An Angular embed (Form Builder cockpit, Component Studio AI panel) | **Layer 3** with `[defaultAgentId]` pinned |
| A React or Vue chat surface | **Layer 2** directly — implement adapters in your framework |
| A Node worker that sends agent messages on a schedule | **Layer 2** — register `ConsoleNotificationAdapter` (default), `NoOpActiveTaskTracker` (default), call `AgentRunner.processMessage` |
| A custom server-side runner that observes conversations | **Layer 2** — subscribe to `Streaming` or `Sessions` |
| **You're forking the widget because you can't customize it through slots/events** | **Stop and file an issue.** That's the gap the slot system is designed to fill. |

---

## 4. The adapter pattern (the boundary between runtime and host)

The runtime needs UI affordances (toasts, active-task indicators, session
lifecycle observability) but cannot import any framework. Hosts implement small
interfaces and register them at bootstrap:

| Adapter | What the runtime calls | Angular default | Headless default |
|---|---|---|---|
| `INotificationAdapter` | `Notify(level, message, ttlMs?)` | Bridges to `MJNotificationService.CreateSimpleNotification` | `ConsoleNotificationAdapter` (console.log/warn/error) |
| `IActiveTaskTracker` | `RemoveByAgentRunId(agentRunId)` | Bridges to `ActiveTasksService.removeByAgentRunId` | `NoOpActiveTaskTracker` (no-op) |
| `ISessionsAdapter` | (observable) `SessionLifecycle$` | `RealtimeSessionsAdapter` bridges `RealtimeSessionService`'s `SessionStarted$` / `ActiveChannels$` / `SessionEnded$` | `NoOpSessionsAdapter` (EMPTY observable) |

### Registration (Angular host)

`ConversationsRuntimeBootstrap` (`providedIn: 'root'`) registers all three at
first injection. Every Angular DI shim service in `@memberjunction/ng-conversations`
takes it as a constructor dependency, so adapters are guaranteed registered
before any shim method runs.

### Registration (non-Angular host)

```typescript
import {
    ConversationsRuntime,
    ConsoleNotificationAdapter,
    NoOpActiveTaskTracker,
    NoOpSessionsAdapter,
} from '@memberjunction/conversations-runtime';

// Console-only defaults are fine for many headless cases — no setup needed.
await ConversationsRuntime.Instance.Config(false, contextUser, provider);

// OR register custom adapters
ConversationsRuntime.Instance.UseNotificationAdapter({
    Notify: (level, message) => myLogger.log(level, message),
});
ConversationsRuntime.Instance.UseActiveTaskTracker({
    RemoveByAgentRunId: (id) => myTaskState.delete(id),
});
ConversationsRuntime.Instance.UseSessionsAdapter(myCustomSessionsAdapter);
```

---

## 5. Default-agent resolution

The runtime answers "what agent should reply to this user message?" through a
5-step chain. The widget exposes step 1 via `[defaultAgentId]`; step 2 is the
app's own first-class agent config; steps 3–4 are the legacy Application Setting
key; step 5 is the global code fallback.

```
1. Explicit input  →  [defaultAgentId] on <mj-conversation-chat-area>
2. App AgentSettings →  Application.AgentSettings.DefaultAgentID
                       (the first-class app agent config — JSONType column;
                        read query-light by ID, cache-served on repeat)
3. App-scoped      →  Application Setting key 'Conversations.DefaultAgentID'
                       where ApplicationID = <current app>   [legacy fallback]
4. Global          →  Application Setting key 'Conversations.DefaultAgentID'
                       where ApplicationID IS NULL
                       (metadata-seeded to Sage at
                        metadata/application-settings/.sage-default-conversation-manager.json)
5. Code-const Sage →  Agents.find(a.Name === 'Sage')  — last-resort fallback
                       (kept so installs without metadata sync still work)
```

`Application.AgentSettings` (a JSONType column, shape `IAgentSettings`) is the
single first-class place an app declares its default/lead agent, the agents
relevant to it (`RelevantAgents` — the realtime co-agent's allowed-delegation
union), app-scoped client tools, and realtime persona/disclosure overrides. The
legacy `Conversations.DefaultAgentID` Application Setting still works as a
fallback for installs that configured it that way.

**Setting a different default for one app:**

```bash
# Add to metadata/application-settings/
{
  "fields": {
    "ApplicationID": "@lookup:MJ: Applications.Name=My Custom App",
    "Name": "Conversations.DefaultAgentID",
    "Value": "@lookup:MJ: AI Agents.Name=My Specialist Agent"
  }
}

mj sync push --dir=metadata --include="application-settings"
```

**Setting a per-conversation default** (overrides app-scoped for that one
conversation): the widget's per-conversation agent picker writes to
`MJConversationEntity.DefaultAgentID`. Higher-priority than step 1.

**An `@` mention outranks every step above.** Addressing an agent in the composer routes
that turn to it, so a surface pinned to one agent hasn't really pinned it while `@` is
available. Close the hole with the per-type mention caps on chat-area —
`[allowAgentMentions]="false"` REMOVES the `@` trigger provider rather than hiding UI,
and leaves `/` skill commands and `#` entity mentions working. All three sit under the
`allowMentions` master (false there disables everything regardless). See the package
README's feature-toggle table.

### Host rules: which agent answers, and when

A chat with several people in it needs agents that answer only when asked, and only the agents the
host allows. The chat area takes those rules as inputs; each defaults to today's behavior. Routing
picks one agent per turn, in this order, skipping any agent `AllowedAgentIDs` leaves out:

```
1. A tagged agent            (the message @-mentions it)
2. Continuity                (the last agent that answered, other than the conversation manager)
3. The conversation's pin    (MJConversationEntity.DefaultAgentID)
4. The host's default        ([DefaultAgentId] on the chat area)
5. The conversation manager  (Sage unless configured otherwise; it may delegate)
```

- **`AgentReplyMode="MentionOnly"`** stops at step 1: a message that tags no agent starts no turn,
  writes no placeholder and fires no turn events.
- **`AllowedAgentIDs`** also narrows the `@` list, the manager's delegation (a single delegation and
  each agent step of a workflow it plans) and the pin and voice pickers.
- **`BeforeAgentTurn`** fires once per turn, before any reply row exists, with the resolved
  `AgentId`, `AgentName`, `Route` and `UserMessageId`. Cancel it and nothing more is written; set
  `RedirectAgentId` to send the turn to another allowed agent.
- **`AgentTurnHandler`** runs the turn on the host's server instead of MJ's path, so the host's
  rules hold on the server and not only in the browser.
- **`AgentHistoryFrom`** is the first moment of the conversation a turn may read. MJAPI's
  `RunAIAgentFromConversationDetail` takes it as the nullable `agentHistoryFrom` argument, and the
  run holds it in its history tools, artifacts, compaction and carried-forward tool results. The
  client names the argument only when it's set, so an older MJAPI keeps working.
- **`MentionPeople`** is the people the `@` list offers, and **`AutoNameConversation`** turns MJ's
  naming of a new conversation off.

The package README's "Chats with several people" section has the full table and an example.

### Handing a conversation to another agent

When a top-level agent determines that another directly discoverable peer agent is a better fit for the conversation (`nextStep.type = "Handoff"`), the host transfers the conversation to that target agent rather than running it as a child sub-agent:

- **What happens in the thread:** The source agent finishes its turn on its reply row with its brief handoff message (`"Transferring you to **<name>**…"` when the model omitted `message`) and records a completed `Handoff` `AIAgentRunStep` naming the target agent (`TargetID`) and the target's new detail row (`OutputData.TargetConversationDetailID`). Immediately below it in the same thread, the host creates a new `In-Progress` assistant `ConversationDetail` row with `ParentID` pointing to the source agent's completed detail row and `AgentID` set to the target agent, then runs the target agent at top level (`depth = 0`) and streams its progress and final response live on that new detail ID.
- **In-thread handoff card and target message treatments (`@memberjunction/ng-conversations`):**
  - The chat area batch-loads `MJ: AI Agent Run Steps` (`StepType = 'Handoff'`) across all loaded agent runs and builds `HandoffsByDetailId` keyed by the source agent's `ConversationDetail` ID.
  - The source message row renders `<mj-agent-handoff-card>` (`role="status"`, `aria-live="polite"`) below its prose in one of three states: **Transferring** (animated baton spark while the target detail row is `In-Progress` or not yet loaded), **Transferred** (source text dimmed to secondary color, arrival pulse on target avatar, preset/brief/continuity chips, and collapsible `<details>` brief), or **Couldn't transfer** (danger border, greyed target avatar, and a user-facing refusal reason and next step mapped from `RefusalReason`). Multi-hop chains render the last two hops plus a `+N` badge.
  - The target agent's message row renders a vertical accent rail (`--mj-handoff-target`), a `"via <Source Agent>"` provenance subline, a preset pill (`PresetName`), its own clock, and a `"Joining the conversation…"` shimmer skeleton while `Status === 'In-Progress'` with empty content.
- **Ownership chrome, stickiness, and Return to Sage:**
  - The chat header displays a `"with <Agent>"` chip for the current conversation owner (every owner, Sage included) alongside the pin picker (`mj-conversation-agent-picker` remains the pin). While a non-manager agent owns continuity, the composer displays `"Replying to <Agent> · Return to Sage"` with an owner-specific placeholder (`Ask <Agent> for changes, like "make the opening faster"`).
  - Routing rule #2 (**Continuity** — `FindContinuityAgentMessage`) walks newest-first along the active branch and stops as soon as it encounters a `User` row that explicitly `@`-mentions the conversation manager (`@Sage`). Clicking **Return to Sage** (or typing `@Sage`) inserts the `@Sage` mention chip via `MessageInputBoxComponent.InsertMention` so the choice persists in the saved user message and survives reloads, returning subsequent unmentioned turns to Sage until a newer handoff occurs.
- **Target and follow-up preset resolution order:** Both initial handoff execution and follow-up `continueWithAgent` turns resolve the active agent's configuration preset via `ResolveConversationAgentPreset` in `@memberjunction/ai-engine-base` (passing the header mode-picker preset only when its `AgentID` matches the continued agent):
  1. **`@mention` pin on the branch path:** Newest-first scan of the active branch path (`ConversationEngine.BranchPathFilterFresh`) for an `@{"type":"agent","id":"<targetAgentId>","name":"<targetAgentName>","configId":"<presetId>"}` token matching the target agent with an `Active` `AIAgentConfiguration` owned by that agent.
  2. **Saved user preference:** The user's `mj.agentMode.<targetAgentId lowercased>` entry in `MJ: User Settings`, matched against preset `Name` exactly on the target agent's `Active` presets.
  3. **Agent default preset:** The target agent's `Active` `AIAgentConfiguration` with `IsDefault === true`.
  4. **`None`:** Passes no `configurationId`.
- **Which hosts follow a handoff — and which never offer it:**
  - **Offer and follow handoffs** (hosts that pass `handoffChain`, up to `MAX_HANDOFF_HOPS = 3` per user turn with cycle rejection): interactive user turns in `RunAIAgentFromConversationDetail` and `RunAIAgent` (where `AllowedAgentIDs`, when provided by the host, narrows the handoff target catalog), `MJAIAgentRequestEntityServer.resumeAgent` when resuming a top-level conversation after user feedback, and `BaseMessagingAdapter` in `@memberjunction/messaging-adapters` when `settings.DisableDelegation` is not set (which calls `AgentRunner.FollowHandoffs` on a copy of the user-visible history, posts `"<Source> transferred you to **<Target>** (<PresetName>)"` on each hop, and validates legacy fallback `handleDelegation` targets through `ResolveHandoffTarget`).
  - **Never offer handoffs** (hosts that omit `handoffChain`, so `Handoff` is omitted from the prompt catalog and rejected if emitted): `RunAIAgentSystemUser`, API-key callers with `apiKeyHash`, guests unless `ALL_AVAILABLE_AGENTS` is set under `TrustReservedRunData`, messaging adapters with `DisableDelegation: true`, scheduled jobs, evaluation harnesses, MCP tool invocations, and any sub-agent run (`depth > 0` or `parentRun` present).

---

## 6. The slot system (extension surface)

The chat-area exposes 8 named template slots. Project a template via the
`mjChatSlot` directive to replace or augment the default rendering. Every
slot is **opt-in** — existing embeds see no UI change.

| Slot | What it covers | Activation |
|---|---|---|
| `header` | Replaces the entire `.chat-header` chrome (title, badges, export/share buttons) | Consumer projects `mjChatSlot="header"` |
| `headerActions` | **Additive** host buttons appended to the DEFAULT header's action strip, after the stock buttons. Suppressed when `header` is projected (that slot owns the whole header, actions included) | Consumer projects `mjChatSlot="headerActions"` |
| `agentPresence` | Sticky-top character/voice-state presence bar | `[showAgentCharacter]="true"` AND optional slot |
| `emptyState` | Replaces the welcome block on a fresh conversation | Consumer projects `mjChatSlot="emptyState"` |
| `messageRenderer` | Per-message renderer (full bubble replacement) | Consumer projects `mjChatSlot="messageRenderer"` |
| `messageExtra` | Additive content inside each default bubble, after the text | Consumer projects `mjChatSlot="messageExtra"` |
| `composerExtra` | **Additive** host UI directly above the composer, wherever the chat area shows one (the new-conversation composer and the empty state's included). Context: `IMJChatComposerExtraContext` | Consumer projects `mjChatSlot="composerExtra"` |
| `demonstrationSurface` | Layout-mode switch — stage takes main pane, messages → side rail | `[showDemonstrationSurface]="true"` AND slot |

### Three ways to consume each slot

Every slot ships with (a) an interface contract, (b) a standalone default
component, and (c) the `mjChatSlot` directive. Pick one:

**1. Project an ad-hoc template**
```html
<mj-conversation-chat-area>
    <ng-template mjChatSlot="emptyState" let-config>
        <div class="my-custom-welcome">
            <h1>Hello there!</h1>
            <p>{{ config?.subtext }}</p>
        </div>
    </ng-template>
</mj-conversation-chat-area>
```

**2. Wrap the default in containment (best for incremental customization)**
```typescript
@Component({
    selector: 'my-warm-empty-state',
    standalone: true,
    imports: [MJChatEmptyStateDefaultComponent],
    template: `
        <div class="warm-frame">
            <warm-tutor-illustration />
            <mj-chat-empty-state-default [Greeting]="Greeting" [Subtext]="Subtext" />
        </div>
    `,
})
export class WarmEmptyStateComponent implements IMJChatEmptyStateComponent { ... }
```

**3. Subclass the default**
```typescript
@Component({ selector: 'my-bubble', standalone: true, template: `...` })
export class MyBubbleComponent extends MJChatMessageBubbleDefaultComponent {
    // Override specific behavior; inherit the rest.
}
```

### Per-message slots — special note

`messageRenderer` and `messageExtra` are per-iteration. `message-list` uses
dynamic component creation (not `*ngFor`), so the slot integration uses a
dual rendering path: `ComponentRef<MessageItemComponent>` for the default,
`EmbeddedViewRef<MessageRendererContext>` for the consumer-projected template.
Both flow through `_renderedMessages: Map<string, RenderedMessageEntry>` with
a `kind` tag for narrowing.

---

## 7. Before/After cancelable events

Three event pairs let the host **observe AND veto** key actions before they
happen, plus session-lifecycle informational events.

| Pair | When it fires | Cancel enforced? |
|---|---|---|
| `(beforeAgentTurn)` / `(afterAgentTurn)` | Once per agent turn, on every route: before any reply row exists, and after a successful turn. `beforeAgentTurn` can also redirect the turn (`RedirectAgentId`) | ✓ Yes |
| `(beforeResponseFormSubmitted)` / `(afterResponseFormSubmitted)` | Around interactive form submission | ✓ Yes |
| `(beforeToolInvoked)` / `(afterToolInvoked)` | Around client-tool dispatch | ✓ Yes |
| `(sessionStarted)` / `(sessionChannelStateChanged)` / `(sessionEnded)` | Realtime session lifecycle | Informational — cancel not applicable |

### Cancel mechanics

```typescript
onBeforeToolInvoked(event: BeforeToolInvokedEventArgs) {
    if (event.ToolName === 'deleteRecord') {
        const ok = await this.confirm('Allow agent to delete?');
        if (!ok) {
            event.Cancel = true;
            event.CancelReason = 'User declined';
        }
    }
}
```

When `Cancel = true`:
- The action does NOT run (tool handler not called, agent turn aborts, form not submitted).
- The matching `(after*)` event does NOT fire.
- For tool cancel: the server receives `Tool dispatch canceled by host: <reason>`, so the agent can adapt.

### Synchronous semantics

`Subject.next()` and `EventEmitter.emit()` notify subscribers synchronously.
Your handler must mutate `event.Cancel` inline — async checks (awaits inside
the handler) won't be picked up. For async confirmations, surface them via
a UI flow that runs BEFORE the action is requested.

---

## 8. Persona & character

Three inputs on chat-area drive the "agent character" UX (default off):

```html
<mj-conversation-chat-area
    [showAgentCharacter]="true"
    [agentCharacterConfig]="{
        avatarUrl: '/sid.png',
        characterName: 'Sid',
        voiceStateMode: 'subtle',  // or 'prominent' for centered presence
        state: 'idle'              // 'idle' | 'listening' | 'thinking' | 'speaking'
    }"
    [emptyStateConfig]="{
        greeting: 'Hi! Want to walk through the lesson?',
        subtext: 'Tap a topic to start.',
        suggestedPrompts: ['What is X?', 'Explain Y']
    }">
</mj-conversation-chat-area>
```

When `[showAgentCharacter]` is `true`, the `agentPresence` slot renders a sticky
bar above the header. Per Matt's 06-10 placement design.

### Assistant identity in the message feed

`agentCharacterConfig` covers only the presence strip. Two further inputs extend the
same identity into every AI **message bubble** — both default `null`, meaning the
engine-resolved agent identity (today's behavior):

| Input | Overrides |
|---|---|
| `assistantDisplayName` | The display name on AI messages (e.g. a per-tenant persona). **Display only** — internal logic such as the conversation-manager check keeps comparing the real agent name, so an override can never change routing or behavior |
| `assistantAvatarUrl` | The AI message avatar — an image replaces the agent's Font Awesome icon; a broken or whitespace URL degrades back to the icon |

Both propagate to already-rendered messages, so a branding config that resolves after
first render (or a mid-session persona switch) updates existing bubbles.

**Deliberately NOT covered**: the run-details expander header and its record link (they
describe the *real* agent's diagnostics), the role tooltip (the agent record's
`Description`), and realtime session cards. Hide those with `showAgentRunDetails` rather
than relabeling internal data.

---

## 9. Design tokens (`--mj-chat-*`)

The widget defines a chat-specific token palette that defaults to MJ's semantic
tokens, so dark mode "just works" without consumer code. Override at any
`:root` scope to theme.

```css
:root {
    /* Bubbles */
    --mj-chat-bubble-user-bg:   var(--mj-brand-primary);
    --mj-chat-bubble-user-text: var(--mj-text-inverse);
    --mj-chat-bubble-agent-bg:  var(--mj-bg-surface-card);
    --mj-chat-bubble-agent-text: var(--mj-text-primary);

    /* Composer */
    --mj-chat-composer-bg:     var(--mj-bg-surface);
    --mj-chat-composer-border: var(--mj-border-default);

    /* Persona */
    --mj-chat-character-accent:       var(--mj-brand-primary);
    --mj-chat-presence-pulse-color:   var(--mj-brand-primary);

    /* Voice state */
    --mj-chat-voice-listening: var(--mj-status-info);
    --mj-chat-voice-thinking:  var(--mj-status-warning);
    --mj-chat-voice-speaking:  var(--mj-brand-primary);

    /* Conversation LIST panel (mj-conversation-list, also via mj-conversation-sidebar).
       Defaults are the stock navy rail; remap onto surface tokens to match the chat
       area. Hover / border / divider / preview / badge / placeholder tints all derive
       from `ink` (or `active-ink` on the active row) via color-mix, so they follow
       their pair automatically. */
    --mj-chat-list-bg:              var(--mj-brand-secondary);
    --mj-chat-list-ink:             var(--mj-brand-on-secondary);
    --mj-chat-list-hover-bg:        color-mix(in srgb, var(--mj-chat-list-ink) 8%, transparent);
    --mj-chat-list-active-bg:       var(--mj-brand-primary);
    --mj-chat-list-active-ink:      var(--mj-brand-on-secondary);
    --mj-chat-list-active-hover-bg: var(--mj-brand-primary-hover);
    --mj-chat-list-accent:          var(--mj-brand-primary);   /* action surfaces */
    --mj-chat-list-accent-ink:      var(--mj-text-inverse);
    --mj-chat-list-accent-hover:    var(--mj-brand-primary-hover);
}

/* Theme override — warm tutor surface */
.warm-tutor :root {
    --mj-chat-bubble-agent-bg: #fef3c7;  /* warm yellow */
    --mj-chat-character-accent: #ea580c; /* warm orange */
}
```

The tokens are injected at runtime by `ConversationsRuntimeBootstrap` via a
`<style id="mj-chat-tokens">` element in `<head>`. (Angular's emulated view
encapsulation rewrites `:root {}` inside `styleUrls`, breaking the global
selector — runtime injection sidesteps the issue.)

The `--mj-chat-list-*` family is the exception: it resolves in the list component's own
`:host` block, onto private `--conv-list-*` names. That indirection is required, not
stylistic — a custom property cannot name itself in its own fallback without forming a
cycle, so the public name and the name the ~40 rules read have to differ. The practical
consequence for consumers is nil: set `--mj-chat-list-*` at `:root` (or any ancestor)
exactly like the rest of the palette. The chrome TOGGLES that go with these tokens
(`showSearch`, `showNewConversationButton`, `showHeaderMenu`, `showSectionHeaders`) are
documented in the package README.

A host that doesn't load MJ's token stylesheet at all should define the list tokens (and
the brand/status tokens they fall back to) explicitly.

---

## 10. Sessions observability

When a user activates voice (or any future realtime channel), the widget's
`<mj-conversation-chat-area>` exposes three informational outputs:

```html
<mj-conversation-chat-area
    (sessionStarted)="onSessionStarted($event)"
    (sessionChannelStateChanged)="onChannelChange($event)"
    (sessionEnded)="onSessionEnded($event)">
</mj-conversation-chat-area>
```

```typescript
onSessionStarted(e: SessionStartedEventArgs) {
    console.log('Session', e.SessionId, 'started with channels:', e.ChannelKinds);
}

onChannelChange(e: SessionChannelStateChangedEventArgs) {
    // e.State is 'open' | 'closed'
    console.log('Channel', e.ChannelKind, 'is now', e.State);
}

onSessionEnded(e: SessionEndedEventArgs) {
    // e.Reason is 'explicit' | 'error' | 'unknown'
    console.log('Session ended:', e.Reason);
}
```

These re-broadcast from `ConversationsRuntime.Instance.Sessions.SessionLifecycle$`,
which is fed by whichever `ISessionsAdapter` the host registered. In Angular,
that's `RealtimeSessionsAdapter` (auto-registered by `ConversationsRuntimeBootstrap`),
which bridges `RealtimeSessionService`'s native observables.

### What's NOT surfaced

- **Channel `'opening'`/`'closing'` transitions.** Only `'open'`/`'closed'` —
  `RealtimeSessionService` only exposes the full channel array, not per-channel
  transitions. Future widening is non-breaking.
- **Server-only close reasons** (`'Janitor'`, `'Shutdown'`). Those happen
  out-of-process while the user's tab is gone; no client push channel today.
  Admin/observability tooling polls `MJ: AI Agent Sessions` for those.

---

## 11. Pre-warming with `@RegisterForStartup`

`ConversationsRuntime` is decorated with `@RegisterForStartup({ deferred: true,
deferredDelay: 5000, severity: 'warn' })`. Five seconds after app boot, the MJ
startup manager fires `HandleStartup()`, which calls `Config(false)` —
pre-loading `AIEngineBase`, `ApplicationSettingEngine`, and `ConversationEngine`
in the background.

Result: the first user to open chat doesn't pay the load cost. Failures log as
warnings (`severity: 'warn'`); boot is never blocked.

---

## 12. Multi-provider considerations

The runtime supports apps that connect to multiple MJ servers in parallel
(federated UIs, multi-tenant clients). Every `Config(forceRefresh, contextUser,
provider)` call accepts an explicit `IMetadataProvider`; when supplied, all
dependent engines (`AIEngineBase`, `ApplicationSettingEngine`,
`ConversationEngine`) scope to that provider.

Adapters are global (singleton), but they receive enough context (sessionId,
agent ID, user) to route correctly. If a future multi-provider setup needs
per-provider adapters, the runtime can be extended with provider-keyed adapter
maps — the interface contract doesn't change.

---

## 13. Examples

### Minimal Angular embed (everything default)

```html
<mj-conversation-chat-area
    [environmentId]="environmentId"
    [currentUser]="currentUser"
    [conversationId]="activeConversationId">
</mj-conversation-chat-area>
```

That's it. Sage replies through the global default agent. Tokens apply
automatically. All slots use defaults.

### Pinned-agent embed (Form Builder cockpit pattern)

```html
<mj-conversation-chat-area
    [defaultAgentId]="formBuilderAgentId"
    [applicationScope]="'Application'"
    [applicationId]="formBuilderAppId"
    [linkedEntityId]="componentsEntityId"
    [linkedRecordId]="currentComponentId"
    [showAgentPicker]="false">
</mj-conversation-chat-area>
```

The Form Builder agent answers (not Sage). New conversations are scoped to the
Form Builder app and linked to the current component record.

### Warm-character surface (Sid pattern)

```html
<mj-conversation-chat-area
    [showAgentCharacter]="true"
    [agentCharacterConfig]="sidCharacterConfig"
    [emptyStateConfig]="warmGreeting">

    <ng-template mjChatSlot="messageRenderer" let-message>
        <mj-chat-message-bubble-default [Message]="message" />
    </ng-template>
</mj-conversation-chat-area>
```

Sid presence at the top. Side-aligned bubble layout (user right, agent left).
Token-themed warm colors via `:root` overrides.

### Tool-call confirmation gate

```typescript
@Component({ ... })
export class MyChatHost {
    constructor(private dialog: MJDialogService) {}

    async onBeforeToolInvoked(event: BeforeToolInvokedEventArgs) {
        const destructive = ['deleteRecord', 'sendEmail', 'createInvoice'];
        if (destructive.includes(event.ToolName)) {
            const ok = await this.dialog.confirm(`Allow agent to call ${event.ToolName}?`);
            if (!ok) {
                event.Cancel = true;
                event.CancelReason = 'User declined';
            }
        }
    }
}
```

### Non-Angular consumer (Node worker)

```typescript
import { ConversationsRuntime } from '@memberjunction/conversations-runtime';
import { setupMyMetadataProvider } from './my-provider';

async function main() {
    const provider = await setupMyMetadataProvider();
    const contextUser = await getServiceUser();

    // Console defaults are fine for a headless worker.
    await ConversationsRuntime.Instance.Config(false, contextUser, provider);

    const runner = ConversationsRuntime.Instance.AgentRunner;
    const result = await runner.processMessage({
        conversationId: 'abc',
        message: userMessage, // the user's saved MJ: Conversation Details row
        // Only the server writes agent replies: it creates the reply row and names it here.
        onReplyAccepted: (reply) => console.log(`reply row ${reply.ConversationDetailId}`),
        applicationId: null,
    });

    console.log(result);
}
```

---

## 14. Reference implementations

| Concern | Code |
|---|---|
| Runtime singleton + adapter slots | `packages/ConversationsRuntime/src/ConversationsRuntime.ts` |
| `INotificationAdapter` + default | `packages/ConversationsRuntime/src/adapters/INotificationAdapter.ts` |
| `IActiveTaskTracker` + default | `packages/ConversationsRuntime/src/adapters/IActiveTaskTracker.ts` |
| `ISessionsAdapter` + default | `packages/ConversationsRuntime/src/adapters/ISessionsAdapter.ts` |
| Default-agent resolver (5-step chain incl. `Application.AgentSettings.DefaultAgentID`) | `packages/ConversationsRuntime/src/default-agent/DefaultAgentResolver.ts` |
| Unified client-tool resolver (`ResolveClientTools` — one tier-agnostic merge: override > session > app > static — used by the async agent prompt builder, the realtime path, and conversations) | `packages/AI/CorePlus/src/client-tool-resolver.ts` |
| App-context snapshot (`AppContextSnapshot` + `View`/`Capabilities` + `FormatAppContextNote`) — fed to async agents (system prompt) and realtime (mint + streaming) | `packages/AI/CorePlus/src/app-context.ts` |
| Angular bootstrap (adapter registration + token CSS injection) | `packages/Angular/Generic/conversations/src/lib/services/conversations-runtime-bootstrap.service.ts` |
| Slot directive + name union | `packages/Angular/Generic/conversations/src/lib/directives/chat-slot.directive.ts` |
| Slot interfaces + defaults | `packages/Angular/Generic/conversations/src/lib/components/slots/` |
| Event arg classes | `packages/Angular/Generic/conversations/src/lib/events/chat-events.ts` |
| Voice → runtime sessions bridge | `packages/Angular/Generic/conversations/src/lib/services/realtime-sessions-adapter.ts` |
| chat-area component | `packages/Angular/Generic/conversations/src/lib/components/conversation/conversation-chat-area.component.ts` |

---

## 15. Related guides

- **[REALTIME_CO_AGENTS_GUIDE](REALTIME_CO_AGENTS_GUIDE.md)** — PR #2787's
  realtime/voice/whiteboard architecture. The runtime's sessions adapter bridges
  to the services described there.
- **[DASHBOARD_BEST_PRACTICES](DASHBOARD_BEST_PRACTICES.md)** — chat surfaces
  embedded into dashboard chrome.
- **[FORMS_ARCHITECTURE_GUIDE](FORMS_ARCHITECTURE_GUIDE.md)** — when the agent
  needs to surface an interactive form (the `(beforeResponseFormSubmitted)`
  event ties into the form-presentation layer).
- **[CHAT_EXTENSIBILITY_GUIDE](CHAT_EXTENSIBILITY_GUIDE.md)** — Slot contracts and custom card/timeline extensions across web and mobile chat.
- **[AGENT_AWARE_UI_GUIDE](AGENT_AWARE_UI_GUIDE.md)** — Client tool dispatch linking chat agents to live Explorer surfaces.
- **[USER_ROUTINES_GUIDE](USER_ROUTINES_GUIDE.md)** — The sidebar Routines section and dedicated conversation-mode execution.
- **[MJ_MEET_GUIDE](MJ_MEET_GUIDE.md)** — Live audio/video rooms, green room, and AI co-host drawers sharing the same UX patterns.
- **[MOBILE_APP_HOSTING_GUIDE](MOBILE_APP_HOSTING_GUIDE.md)** — Reusing the conversations runtime in React Native apps.
- **[UI_LAYERING_GUIDE](UI_LAYERING_GUIDE.md)** — L0–L3 architectural contract governing `@memberjunction/ng-conversations`.
- **[`packages/Angular/Generic/conversations/README.md`](../packages/Angular/Generic/conversations/README.md)** — Angular conversations widget package.
- **[`packages/Angular/Generic/composer/README.md`](../packages/Angular/Generic/composer/README.md)** — Rich message composer and mention plugins.
- **[`packages/Angular/Generic/chat/README.md`](../packages/Angular/Generic/chat/README.md)** — Lower-level chat UI primitives.
