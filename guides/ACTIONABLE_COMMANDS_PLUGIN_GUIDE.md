# Pluggable Actionable Commands & Universal Binding Request Protocol Guide

This guide explains MemberJunction's **Pluggable Actionable Commands** architecture — how AI agents emit structured interactive commands, how OpenApps and BizApps register custom server handlers and inline UI cards with `@RegisterClass` (with zero edits to `ng-conversations` or `MJExplorer`), how headless and GraphQL callers consume and respond to commands programmatically, and how the built-in `request:binding` protocol works across the `L0 → L1 → L1R → L2 → L3` stack.

---

## 1. Architecture Overview & Security Invariant

MemberJunction distinguishes two command channels on agent turns (`packages/AI/CorePlus/src/ui-commands.ts`):

| Channel | Semantics | Pluggable? |
|---|---|---|
| **`ActionableCommand`** | Interactive cards or buttons shown to the user (or returned to a headless caller) requiring **explicit confirmation / trusted click** (`event.isTrusted`) or an authenticated GraphQL mutation. | **Yes** — built-ins + namespaced `CustomActionableCommand` (`'domain:action'`) |
| **`AutomaticCommand`** | Immediate side effects executed without a click (`refresh:data`, `notification`, `start:tour`). | **No** — strictly closed union |

> **Security Invariant:** Plugin commands are **strictly `ActionableCommand`**, never `AutomaticCommand`. An agent cannot silently trigger privilege escalation, OAuth flows, or external writes without explicit user or authenticated headless caller action.

---

## 2. Wire Protocol & Code-Level Parsing Helpers (`@memberjunction/ai-core-plus`)

Every built-in and custom command is typed in `packages/AI/CorePlus/src/ui-commands.ts`:

```ts
import {
  ParseActionableCommands,
  SerializeActionableCommands,
  GetActionableCommandsByType,
  FindActionableCommand,
  ExtractActionableCommandsFromAgentResult,
  IsRequestBindingCommand,
  IsCustomActionableCommand,
  type RequestBindingCommand,
  type CustomActionableCommand,
} from '@memberjunction/ai-core-plus';
```

### Built-in `request:binding` Command Shape

```json
{
  "type": "request:binding",
  "label": "Allow Pepper to access Microsoft 365",
  "provider": "microsoft365",
  "requiredScopes": ["Mail.Read", "Calendars.Read"],
  "reason": "Read your inbox and today's calendar events to build your morning briefing.",
  "onSuccessPrompt": "Access approved — please check my Microsoft 365 inbox and calendar now."
}
```

### Custom OpenApp / BizApp Command Shape

```json
{
  "type": "fpna:approve-scenario",
  "label": "Approve Q4 Forecast Scenario",
  "icon": "fa-solid fa-chart-line",
  "payload": {
    "scenarioId": "scen-42",
    "deltaUsd": 125000
  },
  "metadata": {
    "version": 1
  },
  "onSuccessPrompt": "Scenario approved — please finalize the board deck."
}
```

---

## 3. Loop Agent Prompt Opt-In Gate (`enableBindingRequests`)

Following MJ's capability-gate pattern (`enableTaskGraphs`, `enableHandoff`):

- `LoopAgentTypePromptParams.enableBindingRequests` defaults strictly to **`false` (OFF)** in `packages/AI/Agents/src/agent-types/loop-agent-prompt-params.ts` and `metadata/agent-types/.agent-types.json`.
- It is explicitly enabled (**`true`**) on **`Chief of Staff`** (`metadata/agents/.chief-of-staff-agent.json`) and **`Sage`** (`metadata/agents/.sage-agent.json`).
- Derived personal agents inheriting from `Chief of Staff` via `BaseAgentID` (such as **Pepper**) automatically inherit `enableBindingRequests: true` through `NARROW_ONLY_PROMPT_PARAM_GATES` in `agent-configuration-narrowing.ts` while still preventing non-admin widening from `false → true`.
- When enabled:
  - The Loop Agent System Prompt (`metadata/prompts/templates/system/loop-agent-type-system-prompt.template.md`) renders the `request:binding` instructions.
  - **Path A (Explicit LLM):** The agent may emit `request:binding` directly in `actionableCommands` or via `emit_ui_commands` / `complete_task`.
  - **Path B (Deterministic Tool-Error Upgrade):** `RecordDeterministicBindingRequestFromAction()` in `AgentActionExecutionHelper.ts` intercepts `AGENT_NOT_BOUND`, `INSUFFICIENT_PROVIDER_SCOPES`, `TOKEN_EXPIRED_REAUTH_REQUIRED`, `ACCOUNT_NOT_CONNECTED`, and `PolicyField === 'ConnectedAccountBinding'` failures and queues a `request:binding` command automatically (falling back to `open:resource` when disabled, and never emitting a binding card for org-level governance policy blocks).

---

## 4. Registering a Custom Server Command Plugin (`@RegisterClass`)

Create a subclass of `BaseServerActionableCommandHandler` from `@memberjunction/ai-agents` and decorate it with `@RegisterClass(BaseServerActionableCommandHandler, '<your:type>')`:

```ts
import type { CustomActionableCommand } from '@memberjunction/ai-core-plus';
import {
  BaseServerActionableCommandHandler,
  type HeadlessActionableCommandResult,
  type ServerActionableCommandHeadlessContext,
  type ServerActionableCommandSanitizeContext,
} from '@memberjunction/ai-agents';
import { RegisterClass } from '@memberjunction/global';

@RegisterClass(BaseServerActionableCommandHandler, 'fpna:approve-scenario')
export class ApproveScenarioCommandHandler extends BaseServerActionableCommandHandler<CustomActionableCommand> {
  public override Sanitize(
    commands: readonly CustomActionableCommand[],
    ctx: ServerActionableCommandSanitizeContext
  ): CustomActionableCommand[] {
    // Validate payload, enforce permissions, deduplicate, and strip spoofed fields
    return commands.map((cmd) => ({
      ...cmd,
      metadata: { ...(cmd.metadata ?? {}), sanitizedByAgentId: ctx.Agent?.ID },
    }));
  }

  public override async HandleHeadless(
    command: CustomActionableCommand,
    responsePayload: Record<string, unknown>,
    ctx: ServerActionableCommandHeadlessContext
  ): Promise<HeadlessActionableCommandResult> {
    // Persist approval under ctx.ContextUser using BaseEntity.Save()
    return {
      Success: true,
      Message: `Approved scenario by ${ctx.ContextUser.Email}`,
      Data: { scenarioId: command.payload?.['scenarioId'], approved: responsePayload['approved'] === true },
    };
  }
}
```

Both `AgentRunFinalizationHelper` and `AgentMessagingHelper` invoke `SanitizeActionableCommandsWithPlugins()` automatically before commands are persisted to `MJ: Conversation Details.ActionableCommands` or returned over GraphQL.

### Built-in Anti-Spoofing Guardrails (`RequestBindingCommandHandler`)

The built-in `'request:binding'` handler enforces:
1. **Feature gate enforcement:** Strips all `request:binding` commands when `enableBindingRequests !== true`.
2. **Trusted principal stamping:** Ignores LLM-supplied `principalName`; defaults `principalId` to `ctx.Agent.ID` and resolves display names strictly from MJ metadata (`AIEngineBase` / `Metadata`).
3. **Cross-principal detection:** If an agent targets another agent or an application, stamps `isCrossPrincipalRequest: true` and `requestingAgentName` so the UI displays a prominent amber warning banner.
4. **Fail-closed scope filtering:** Strips wildcards (`*`), prototype keys (`__proto__`, `constructor`), whitespace/comma tokens, and oversized entries; caps lengths on `label` (120), `reason` (240), and `onSuccessPrompt` (400).
5. **Deduplication & scope unioning:** Collapses multiple requests for the same `(provider, principalType, principalId)` into one unified card with unioned `requiredScopes`.

---

## 5. Registering a Custom Inline UI Card Plugin (`@RegisterClass`)

Import `BaseActionableCommandRenderer` from `@memberjunction/ng-base-types` (L2A — zero dependency on `ng-conversations` or `MJExplorer`) and register your Angular component:

```ts
import { RegisterClass } from '@memberjunction/global';
import {
  BaseActionableCommandRenderer,
  type ActionableCommandRendererContext,
  type ActionableCommandRendererDescriptor,
} from '@memberjunction/ng-base-types';
import { ApproveScenarioCardComponent } from './approve-scenario-card.component';

@RegisterClass(BaseActionableCommandRenderer, 'fpna:approve-scenario')
export class ApproveScenarioCommandRenderer extends BaseActionableCommandRenderer {
  public override CanRender(context: ActionableCommandRendererContext): boolean {
    return !context.ReadOnly;
  }

  public override ResolveComponent(): ActionableCommandRendererDescriptor {
    return { ComponentType: ApproveScenarioCardComponent };
  }
}
```

`@memberjunction/ng-conversations` (`<mj-actionable-command-host>` inside `message-item`) automatically discovers every registered renderer by `command.type`, binds `[Command]`, `[Provider]`, `[ConversationId]`, `[ConversationDetailId]`, and `[Disabled]`, and forwards `(ContinueRequested)` and `(ManageDrawerRequested)`. Any command without a registered card renderer falls back gracefully to a standard button inside `<mj-actionable-commands>`.

---

## 6. Headless & GraphQL Consumption

### TypeScript / Server (`AgentRunner`)

```ts
import {
  ExtractActionableCommandsFromAgentResult,
  GetActionableCommandsByType,
  type RequestBindingCommand,
} from '@memberjunction/ai-core-plus';
import { HandleActionableCommandHeadless } from '@memberjunction/ai-agents';

const commands = ExtractActionableCommandsFromAgentResult(agentResult);
const bindingRequests = GetActionableCommandsByType<RequestBindingCommand>(commands, 'request:binding');

if (bindingRequests.length > 0) {
  const outcome = await HandleActionableCommandHeadless(
    bindingRequests[0],
    { action: 'approve', connectedAccountId: 'acct-uuid', allowedScopes: ['Mail.Read'] },
    { ContextUser: currentUser }
  );
}
```

### GraphQL (`RunAIAgent` & `HandleAgentActionableCommand`)

- `AIAgentRunResult` exposes both `result` (containing `actionableCommands`) and a top-level `actionableCommandsJSON` scalar field so GraphQL clients can parse commands directly with `ParseActionableCommands(res.actionableCommandsJSON)`.
- Headless GraphQL clients can respond programmatically to any registered command plugin via the authenticated `HandleAgentActionableCommand(commandJSON, responsePayloadJSON, conversationId, conversationDetailId)` mutation on `RunAIAgentResolver`.

---

## 7. Universal Binding Request Card Stack (`L0 → L1 → L1R → L2 → L3`)

- **L0 (`@memberjunction/connected-accounts-core`):** Pure headless 4+1 Smart State Machine (`ComputeBindingRequestState`: `ready_to_bind`, `expand_scopes`, `reconnect_required`, `connect_and_bind`, `org_disabled`, `bound`), `ClassifyScopeRisk()` (`read` vs `elevated` amber `Send / Write` badge), and strict catalog scope sanitization.
- **L1 (`@memberjunction/connected-accounts-core/dom`):** Single `MJBindingRequestCardController` supporting `Presentation: 'inline' | 'dialog-body' | 'drawer-header'`, trusted-click enforcement, HTML escaping, and 100% `--mj-*` semantic design tokens in `styles/styles.css`.
- **L1R (`@memberjunction/connected-accounts-react`):** Thin `<MJBindingRequestCard />`, `<MJBindingRequestDialog />`, and `<MJBindingRequestDrawer />` wrappers.
- **L2 (`@memberjunction/ng-connected-accounts`, `mjUILayer: "L2A"`):** Provider-scoped `ConnectedAccountsClientService`, `<mj-binding-request-card>`, `<mj-binding-request-dialog>`, `<mj-binding-request-drawer>`, and `@RegisterClass(BaseActionableCommandRenderer, 'request:binding')`.
- **L3 (`@memberjunction/ng-conversations`, `@memberjunction/ng-dashboards`):** Zero-duplication consumers; zero edits required in `MJExplorer` or `MJAPI`.
