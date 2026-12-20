# Architecture and contracts

[Overview](README.md) · [Delivery order](02-phased-implementation-roadmap.md) · [Verification](03-live-playwright-and-e2e-test-plan.md) · [Runtime flows](04-realtime-and-async-execution.md)

A goal describes the outcome a user wants. A proposal describes one way to advance it. Only the host that owns the target can decide whether that proposal is still safe to execute. Only a fresh observation can establish the result. This design adapts the separation of responsibilities in [NOCA](https://github.com/NVIDIA/NOCA) to MJ’s existing hosts.

## 1. Share the decision rules, keep execution with the owner

```mermaid
flowchart TD
    R["Realtime call"] --> Select
    C["Connected chat"] --> Select
    W["Worker or workflow"] --> Select
    Select{"Which authorized target did the user mean?"}
    Select -->|MJ operation| MJ["Server Action or mounted MJ tool"]
    Select -->|Verified local tab| Tab["Shared surface or extension channel"]
    Select -->|Watched or isolated browser| Server["MJComputerUseEngine on server"]
    Select -->|Granted monitor| Desktop["ComputerUseEngine in Electron main"]
    Server --> Web["Playwright / CDP owner"]
    Desktop --> OS["DesktopControlHostManager"]
    MJ --> Check
    Tab --> Check
    Web --> Check
    OS --> Check
    Check["Check the requested outcome against fresh state"] --> Report["Safe result to the original caller"]
    Select -->|No eligible binding| Help["Ask for a target or return blocked"]
```

The selector is a pure decision over **available, authorized capabilities for one target**. Each host discovers and enforces its own capabilities. There is no central service with ambient access to all four. See the [runtime eligibility table](04-realtime-and-async-execution.md#choosing-a-target) for the allowed combinations.

| Owner | Keep | Add |
| --- | --- | --- |
| [ComputerUse](../../packages/AI/ComputerUse/package.json) | Node engine, `BaseBrowserAdapter`, parser, judge, loop detection, [DOM probe](../../packages/AI/ComputerUse/src/browser-probe/index.ts), test replay | Browser-safe `./contracts` and `./controls` exports alongside `./browser-probe`, pure transition rules, optional strict run policy and a post-action observation hook. Add `exports` and `typesVersions`. |
| [ControlSecurityCore](../../packages/AI/ControlSecurityCore/src/lease/ControlLeaseManager.ts) | Tier, managed policy, lease, sensitive target checks and audit | Host-owned pending approvals, invalidation and one-shot consumption. Accept opaque binding data. Keep the dependency direction from ComputerUse to ControlSecurityCore. |
| [MJComputerUse](../../packages/AI/MJComputerUse/src/engine/MJComputerUseEngine.ts) | Provider-scoped MJ integration, prompt selection, credentials, [step tracking](../../packages/AI/MJComputerUse/src/engine/agent-run-step-tracker.ts) | Trusted execution context, private prompt options, bounded verification, typed result projection and durable recovery adapter. |
| [Realtime runtime](../../packages/RealtimeRuntime/src/session/RealtimeSessionRuntime.ts), [agent SDK](../../packages/AI/AgentsClient/src/generic/AgentClientSession.ts), Angular | Tool registration, event delivery, progress, UI | Capability discovery, revocation and safe response serialization. Import only browser-safe modules. |
| Electron, extension, server browser | The existing input, policy and transport implementations | Final validation, per-target serialization, dispatch receipt and fresh readback. |

Keep `./contracts` and `./controls` free of Node, Playwright, Electron, Chrome, DOM globals, Angular and MJ entity classes, including transitive runtime imports. Test the built subpath in a browser bundle. Preserve the Node root barrel and avoid re-exporting another package’s symbols. Use per-run state, injected clocks and named policy limits for deadlines, observation age, refresh attempts, cost and retention. Expire everything when its owner ends.

### One implementation of the control loop

Add a pure `GuardedStepExecutor` under `packages/AI/ComputerUse/src/controls/`. Export it from `@memberjunction/computer-use/controls` and use that same implementation inside the Node engine. The contracts subpath contains only types. The controls subpath supplies executable code. Inject the controller, policy callbacks, clock and effect store. Keep native handles, credentials and approval records inside the host. Neither subpath imports MJComputerUse or host packages.

| Call site | Responsibility |
| --- | --- |
| `ComputerUseEngine.Run` → `executeSingleStep` | Own the observe/plan loop, budgets, stagnation detection and judge scheduling. Hand one validated proposal to the executor. |
| `GuardedStepExecutor` | Check the binding, reserve the effect, call the authorized controller, classify its receipt, request successor state and evaluate evidence. Supply the same outcome classifier and completion check for direct verbs and resume. |
| `IActionController.Execute` | Revalidate and enforce policy at the last boundary. Return a dispatch receipt. Only the target owner can assert that no input was issued. |
| `MJComputerUseEngine` → `MJProgressComputerUseEngine` | Inherit the loop. Supply provider-aware prompt and persistence hooks, then relay safe progress. |
| Electron main | Compose the base engine with `DesktopControlBrowserAdapter` and typed prompt hooks. Extend the adapter to carry the full stamped request to the host. Reducing it to `Click(x, y)` would lose that binding. |
| Extension and shared tab | Invoke the browser-safe executor for one verb inside the existing host gate. Keep authorization outside the page. The final receiver also checks live identity. |
| Test driver | Run strict live fixtures through the real engines. Keep deterministic replay isolated, with its existing oracles and ownership rules. |

Start with explicit strict mode so existing adapters remain source-compatible. In strict mode, an adapter without required hooks fails admission. Once [conformance](03-live-playwright-and-e2e-test-plan.md#core-reuse-gate) passes, make it the default for supported live callers. Maintain the old adapter surface for existing test and read-only consumers. Classify incomplete legacy receipts conservatively.

## 2. Bind one proposal to one observation

The following are **proposed** contract excerpts. Keep existing action vocabularies in their owning packages. Parse model output into the supported subset before creating a request. The host creates the binding and retains the sensitive material. The model can reference a handle, but cannot supply its own principal, permission level, display, deadline or approval.

```typescript
export type BoundTarget =
    | { readonly Kind: 'widget', readonly SurfaceID: string, readonly ComponentID: string }
    | { readonly Kind: 'browser', readonly PageID: string, readonly FrameID: string, readonly DocumentID: string }
    | { readonly Kind: 'desktop', readonly DisplayID: string, readonly LayoutEpoch: number, readonly WindowID: string }

export interface ObservationStamp {
    readonly ObservationID: string
    readonly GoalID: string
    readonly BindingID: string
    readonly Generation: number
    readonly Target: BoundTarget
    readonly ObservedAtTick: number
    readonly ExpiresAtTick: number
}

export interface ProposedEffect<TAction> {
    readonly EffectID: string
    readonly AttemptID: string
    readonly ObservationID: string
    readonly TargetHandle: string
    readonly Action: TAction
    readonly RequirementIDs: readonly string[]
}

export type DispatchReceipt =
    | { readonly Kind: 'refused', readonly Reason: 'stale' | 'blocked' | 'cancelled' | 'approval_required' }
    | { readonly Kind: 'issued', readonly EffectID: string }
    | { readonly Kind: 'uncertain', readonly EffectID: string }

export interface IActionController<TAction, TObservation extends { readonly Stamp: ObservationStamp }> {
    Observe(signal: AbortSignal): Promise<TObservation>
    Execute(request: ProposedEffect<TAction>, signal: AbortSignal): Promise<DispatchReceipt>
}
```

`BindingID` resolves **inside the owner** to the current workspace/provider, acting user, run or call, target instance, capture/grant or server policy, allowed verbs, exposure and deadline. Use a monotonic clock local to that owner. A restart invalidates its stamps. Never restore a timestamp or live handle from another process. Keep raw window metadata, selectors, pixel buffers and private values out of the public stamp.

1. **Observe.** Check exposure and policy before reading. Capture identity before and after sampling state, elements and any permitted image. Discard a torn sample if the binding or target changed. Return scoped handles and the minimum sanitized state the planner needs.
2. **Plan.** Prefer a semantic operation. For the vision loop, preserve [ResponseParser](../../packages/AI/ComputerUse/src/engine/ResponseParser.ts) and its `actions`, `toolCalls` and `requestJudgement` shape. Translate the legacy desktop single action at the boundary. `done` becomes a request for assessment. `needs_user` stops planning. Reject malformed, unsupported, mixed tool/action and multi-mutation output before executing anything. Treat text on screen as untrusted data.
3. **Authorize.** Resolve the handle against this observation. Check the principal, grant, user and enterprise restrictions, target, sensitive content, verb, budget and any required approval. A refusal ends this attempt. A stale observation can be refreshed within budget while the same authority remains valid.
4. **Dispatch once.** Serialize all direct verbs and goal actions for this target. Reserve the effect before sending it. After every asynchronous dependency, check cancellation and generation again. Perform the last available target check at the actual receiver, then consume approval and issue the exact prepared input without yielding to another queued action. A separate `ValidateObservation()` RPC cannot guarantee this.
5. **Reconcile.** Invalidate handles at dispatch. Observe the successor after bounded settle. An input receipt proves only issuance. Unknown effects block further writes until resolved. [Recovery](04-realtime-and-async-execution.md#effect-recovery) covers process loss and duplicate delivery.

Use the strict path in [ComputerUseEngine](../../packages/AI/ComputerUse/src/engine/ComputerUseEngine.ts) **before** `executeStepActions`. It can execute tool calls before browser actions. Setting `MaxActionsPerStep` alone would miss that path. Cover initial navigation, direct verbs, tool calls, automatic overlay dismissal and retries. Disable any helper that can mutate outside the same policy. Preserve test-only replay, checkpoint tours and ordinary adapters through explicit run modes.

### Help the agent find the right control

Today [`executeSingleStep`](../../packages/AI/ComputerUse/src/engine/ComputerUseEngine.ts) captures an image before it checks the optional [`ElementGrounding`](../../packages/AI/ComputerUse/src/types/params.ts) flag. Settling can also capture images. The [indexed action vocabulary](../../metadata/prompts/templates/computer-use/_includes/controller-actions.md) already supports `ClickElement` and `TypeIntoElement`. [Enabling extraction](03-live-playwright-and-e2e-test-plan.md#reproducing-the-core-failures) makes those actions usable, but still captures pixels.

Give strict runs in **ComputerUse** one observation policy, selected from the host's capabilities and the user's grant. Apply it to the controller, judge, settling, retries and terminal readback.

1. **Start with structure.** For a browser form use DOM roles, accessible names, scope, current state and visible validation messages. For a desktop use the equivalent accessibility nodes. Filter private fields **before** [serializing elements](../../packages/AI/ComputerUse/src/engine/perception.ts), which can include values. Keep the full binding with the owner. Show the model only approved context and short indices valid for this observation.
2. **Disambiguate.** Two rows can each have an Edit button. Expose the authorized row identifier, dialog or frame that distinguishes them. If the list is truncated, let the agent narrow the search or scroll the relevant container and obtain a fresh list. Never reuse a prior index. If the intended customer remains ambiguous, ask.
3. **Use vision selectively.** If a chart or canvas requires pixels and policy allows them, send the relevant region and retain its transform for hit testing. A failed extractor alone cannot authorize coordinates. For state-only runs use readiness signals and scoped state changes for settling. Skip screenshot calls, hash checks, image history and image prompt parts entirely. Support text-only requests in both the [standalone controller](../../packages/AI/ComputerUse/src/types/controller.ts) and [MJ prompt bridge](../../packages/AI/MJComputerUse/src/engine/MJComputerUseEngine.ts).
4. **Learn from each step.** Pass back the observed change, remaining requirements and a safe reason for lack of progress. If a filter reset after rerender, restore it only when the previous result is known. If a modal now owns focus, inspect it before proceeding. Feed target state and verified progress into [`DetectLoop`](../../packages/AI/ComputerUse/src/engine/step-control.ts) so a changing banner cannot hide a repeated failure. On a cycle, try a different permitted observation within budget or ask for help. Never repeat an uncertain write.

Reuse the settled successor as the next planner input while its binding remains valid. Check already-satisfied requirements before another model call. Use the same rules in voice and background work, with separate time and cost budgets.

## 3. Validate at the input boundary

### Desktop and multiple monitors

Bind the picker’s actual capture source to a stable display ID, layout epoch, global logical bounds, rotation, scale, captured pixel dimensions and the transform into the planner image. Validate the selected source against the stream that started. Record the foreground and hit-tested window identity, process, bounds, focused control and target region. Window title alone is insufficient. Comparing digest strings cannot measure a shift in bounds.

* The [desktop backend](../../packages/DesktopApp/src/control/desktop-host-control-backend.ts) supplies the shared viewport. Refresh the [adapter](../../packages/AI/ComputerUse/src/desktop/DesktopControlBrowserAdapter.ts) on layout change. Remove any fallback to primary or virtual-root capture. Unknown source, uncertain mapping, unsupported window-only capture or changed topology suspends input.
* Add bounds and stable per-observation node handles through [native contracts](../../packages/DesktopApp/src/control/desktop-control-contracts.ts), the [backend interface](../../packages/AI/ComputerUse/src/desktop/DesktopControlBackend.ts) and the adapter. Feed permitted AX nodes into the engine’s `ExtractInteractiveElements` path. Resolve an index back to a unique live node and check its role, state, bounds and hit target. Otherwise request a new observation. Mask secure nodes before any planner call.
* For full-frame, aspect-preserving resize, accept only finite normalized coordinates in `[0, 1000]`. Reject invalid points. A cropped or padded image requires a recorded inverse transform. Convert once, bypassing `scaleActionsToViewport` for this representation. That method treats click/scroll differently from move/drag.

```text
localX = round(nx / 1000 × (widthDip  − 1))
localY = round(ny / 1000 × (heightDip − 1))
globalDip = (originX + localX, originY + localY)
```

For a 1920 × 1080 display at (−1920, −200), the bottom-right corner (1000, 1000) maps to (−1, 879). A 2× capture keeps the same logical endpoint. Map to native units with the owning display’s transform, including the virtual origin. Multiplying a global coordinate by one scale factor breaks mixed-DPI layouts.

* Prepare one immutable target for guard, preview and dispatch. Check both drag endpoints and the allowed path, pointer moves, click and scroll. Reject ungrounded scroll, global-coordinate overrides, wallpaper, occlusion, sensitive targets and out-of-scope points. For typing and keys, require the same focused, permitted control on the shared display. Recheck at the native boundary. If the OS cannot prove the target, withhold that capability.
* Prove capture and input together per backend. For [macOS](../../packages/DesktopApp/src/control/macos-input-backend.ts) validate selected display and Quartz mapping. For [Windows](../../packages/DesktopApp/src/control/windows-input-backend.ts) exercise per-monitor conversion through screen capture, hit testing and cursor placement. For [Linux](../../packages/DesktopApp/src/control/linux-input-backend.ts) certify X11 and Wayland separately. A matching image size or successful shell call cannot establish display identity.

### Browser and MJ controls

Check page/tab, document and frame generation, origin and authorized destination, navigation, viewport, zoom/scroll, target identity, enabled state and current hit target. Include document replacement at the **same URL**. A mutation counter helps detect invalidation, but cannot detect every overlay, animation or focus change. On unrelated churn, re-resolve a unique stable target and recheck actionability. Changed identity or geometry requires a fresh proposal and approval. Pixel fallback for a canvas stays inside the same authorized page.

Reuse the remote browser’s [structured page observation](../../packages/AI/RemoteBrowser/Base/src/remote-browser-session.ts) and [DOM inspection helpers](../../packages/AI/RemoteBrowser/Cdp/src/dom-inspection.ts). `InspectPageDom` already emits `ObservationID` and element refs, and `FillPageFields` reads back fields. Scope that ID to the page generation and require it on mutations. Preserve the existing `guardedClick` and `ResolveKeyTarget` human-only decisions for protected controls across goal, direct click, Enter and Space paths. An injected Playwright adapter must consult the same host policy. Include a protected control as a negative fixture and an authorized reversible Save as the positive fixture.

Keep [LocalBrowserChannel.ApplyVerb](../../packages/BrowserExtension/Core/src/channel/LocalBrowserChannel.ts) in front of extension adapters. Carry handles through the side panel and the [generated content script](../../packages/BrowserExtension/Builder/src/ExtensionBrandBuilder.ts) as well as [Core](../../packages/BrowserExtension/Core/src/adapters/InPageContentScriptExecutor.ts) and CDP. Check at the last receiver. Choose the backend before a mutation. Suppress auto-escalation, reinjection, selector healing and dead-handle retries after possible input. Treat `PressEnter` and form submission as effects in their own right.

For MJ controls, reuse the component’s handles, visibility, field permissions, veto and `AuthorizeChange`. For server operations, use the authenticated provider and acting user to read back the precise record and fields. A server operation needs no synthetic viewport or desktop grant.

## 4. Make approval a host decision

Consent to a session defines an upper bound. A write may still require a separate decision. Retain the existing `Disabled`, `SeeOnly`, `CoBrowseHighlight`, `ActWithApproval` and `ActSupervised` ladder. Never request a stronger tier to work around an unavailable prompt. Until Guided Click works end to end, disable that option and refuse its mutations.

* **Prepare** a host-owned immutable record for the authorized user, workspace, call, lease, generation, observation, exact verb and arguments, target, effect and expiry. Use canonical comparison or a private fingerprint, including the resolved destination and any referenced value version. Keep raw values private. A caller-supplied digest, nonce, `ApprovedByUser` or `Actor: user` carries no authority.
* **Preview** the safe operation and destination in trusted chrome. Show the control and effect, such as “Save the Enterprise plan for Alex”, with Approve once, Deny and Stop. Render highlights separately from the clickable approval surface. Accept a response only from the registered approval window or extension UI for that pending request. Keep untrusted page content out of the decision channel.
* **Revalidate** the target and all policies after the UI closes. If the dialog moved focus, verify the original target again. Expire on timeout, denial, pause, replacement, loss of exposure or drift. Under the target lock, consume the pending decision once immediately before dispatch. Concurrent duplicates join the same outcome. Never accept direct IPC approval flags or backend defaults as a substitute.
* **Revoke** synchronously at the host on Stop, kill switch, session loss, share end or policy downgrade. Increment generation first. Invalidate pending work, abort inference and queued input, close pending prompts and prevent late window creation. A completed OS call cannot be undone. Keep its possible effect for reconciliation. Human takeover pauses autonomous input and requires deliberate resume with fresh observation.

Both extension ladder checks, the supervisor and the desktop host must evaluate the same live binding. Keep the user/agent distinction. An approval cannot override a blocked app, password field, one-time code, origin, enterprise rule, data-access restriction or change veto. Never expose a privileged approval handler to the general tool context.

## 5. Make success verifiable

At admission record a non-empty set of requirements from the user’s goal and the tool’s declared semantics. Keep the original criteria across replans. For “save Enterprise for Alex”, require the right record and persisted plan. A changed region, a success toast for a different record or a checked radio button in an unsaved form is insufficient.

| Goal | Sufficient evidence | Misleading signal |
| --- | --- | --- |
| Read a value | Current authorized value for that target | Cached text from a previous tab |
| Ensure a state | A trusted current read already satisfies it, or a fresh read after the change does | Input event fired |
| Create, submit or send once | Receipt tied to this operation or authoritative lookup by its unique reference | Spinner disappeared, unrelated receipt, matching generic headline |
| Visually inspect a layout | Current, permitted visual evidence for the named region, independently assessed | A global frame changed |

Collect a settled observation **after** the final effect. Keep pre-action evidence separate. Reuse [verdict.ts](../../packages/AI/ComputerUse/src/engine/verdict.ts) for URL and visible/absent element predicates. Add explicit value, selected state, target, validation error and receipt checks. [HybridJudge](../../packages/AI/ComputerUse/src/judge/HybridJudge.ts) and [step control](../../packages/AI/ComputerUse/src/engine/step-control.ts) remain useful for progress and stagnation. Bypass the cross-attempt verdict cache for final verification. Cover every terminal path, including forced final judge and budget expiry.

[Perceptual hashing](../../packages/AI/ComputerUse/src/utils/perceptual-hash.ts) expects PNG. Compute on a valid local image before JPEG downscale or explicitly decode first. An empty hash means unavailable. `HashDistance` returns 64 for missing input, which must never count as a change. Animation can move the hash while a save fails. A small checkbox can change with no detectable global delta.

Use a separate assessor only where the requirement needs interpretation and the remaining budget permits it. Give it the requirements and sanitized observations. Validate its cited IDs against the current target, run, requirement and observation, reject missing or invented references and let deterministic failures veto a positive model judgment. Never use a second model to infer that an uncertain external transaction committed.

```typescript
export interface EvidenceItem {
    readonly EvidenceID: string
    readonly RequirementID: string
    readonly ObservationID: string
    readonly Kind: 'record' | 'receipt' | 'widget' | 'dom' | 'ax' | 'visual'
    readonly Passed: boolean
}

export type CompletionEvidence = {
    readonly GoalID: string
    readonly EvidenceIDs: readonly string[]
    readonly EffectState: 'none' | 'confirmed' | 'unresolved'
    readonly Summary: string
} & (
    | { readonly Status: 'verified_done', readonly Success: true, readonly EffectState: 'none' | 'confirmed', readonly Outcome: 'changed' | 'already_satisfied' | 'read' }
    | { readonly Status: 'unverified_no_change' | 'needs_user' | 'ambiguous' | 'blocked' | 'stopped' | 'limit' | 'failed',
        readonly Success: false, readonly NextStep: 'observe' | 'ask_user' | 'stop' }
)
```

Require at least one current passing item for **every** criterion for `verified_done`. Generate summaries and next steps from approved reason codes and authorized labels. An unresolved effect blocks a positive result even when the overall goal appears plausible. Progress, an accepted request, a successful click and completion are separate events. [Boundary mappings](04-realtime-and-async-execution.md#reporting-the-outcome) preserve older clients.

## 6. Separate what can be seen, sent and stored

| Boundary | Required behavior |
| --- | --- |
| Sampling | Check effective exposure, purpose and target. Recheck before returning a sample. Suppress blocked screens, private subtrees, credentials and unrelated windows. If a safe crop or mask cannot be established, withhold the image and request human help. |
| Model egress | Electron owns the loop. A vision call through MJAPI still transmits pixels to MJAPI and potentially its configured vendor. Disclose that in consent. Require the approved endpoint, model policy and retention guarantees for planner, assessor, heal and fallback. A state-only grant forbids sending pixels. |
| MJ persistence | Set `PersistStepMedia = false` explicitly on private runs. Enforce `OmitResultAndMessagesInRunLog` server-side on the [prompt runner](../../packages/AI/Prompts/src/AIPromptRunner.ts), including child, error and fallback paths. Media omission alone leaves text. Check cache, provider diagnostics, step payloads, Action params and outputs separately. |
| Voice and chat | Project both arguments and results before relay, storage and model delivery. Revalidate on the server. Include nested `ContextTool` arguments, hidden conversation turns, app context, tool errors and agent step history. Clipping a string or marking a message hidden does not redact it. |
| Audit and recovery | Keep minimal reason codes, owner-scoped IDs, sequence, timings, effect state and policy decisions. Restrict access and retention. Never depend on a diagnostic file for replay protection. Refuse a mutation if required audit or recovery state cannot be recorded. |
| Diagnostics | Default to in-memory counters. Allow an optional sanitized `traj.jsonl` sink under explicit policy. No automatic frames on failure. In ephemeral mode disable payload persistence and frame export. Report optional sink failure without repeating an effect. |

Example diagnostic event for an acknowledgment lost after submission:

```json
{"SchemaVersion":1,"RunID":"r7","Seq":9,"Kind":"reconcile","EffectID":"e2","ObservationID":"o4","Reason":"receipt_missing","DurationMs":180}
```

Use a closed schema per event kind (`observe`, `plan`, `approval`, `preflight`, `dispatch`, `reconcile`, `assess`, `end`). Exclude typed text, argument hashes of private values, raw goals, prompts, page text, titles, full URLs, selectors, file paths, screenshots, model prose and raw errors. Run a canary across each sink. Enforce configured expiry and byte limits, and make export an explicit authorized action. See [field security](../../guides/FIELD_LEVEL_SECURITY_GUIDE.md) for data projected to another principal.

## 7. Keep the model contract in metadata

* Preserve [Computer Use controller and judge](../../metadata/prompts/.computer-use-prompts.json) and their [shared includes](../../metadata/prompts/templates/computer-use/_includes/). Keep [generated defaults](../../packages/AI/ComputerUse/scripts/generate-prompt-parts.mjs) in sync. Document supported actions per host and include expected effects, current scoped handles and safe feedback.
* Migrate [Desktop Control – Vision Planner](../../metadata/prompts/templates/realtime/desktop-control-vision-planner.template.md) with an explicit versioned parser. Use a metadata-backed assessor variant only if the existing judge cannot express the required citations. Configure models, fallback and effort in metadata. No hardcoded model list in the controller.
* Update the [session note](../../metadata/prompts/templates/realtime/desktop-control-session-note.template.md), [surface framing](../../metadata/prompts/templates/realtime/co-agent-interactive-surface-framing.template.md), [broker](../../packages/AI/Agents/src/realtime/realtime-tool-broker.ts) and tool descriptions together. Tell the agent to respect the active tier, surface uncertainty and wait for confirmation. Enforce every rule in code even if the model ignores the prompt.
