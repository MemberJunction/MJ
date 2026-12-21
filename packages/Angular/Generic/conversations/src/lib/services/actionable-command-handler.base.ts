import type { Injector } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { InvokeUICommand } from '@memberjunction/ai-core-plus';

/**
 * Execution context handed to a registered {@link BaseActionableCommandHandler} when the user
 * clicks an `invoke:handler` actionable command button in a conversation.
 */
export interface UICommandExecutionContext {
  /** The generic `invoke:handler` command emitted by the agent. */
  Command: InvokeUICommand;
  /** Conversation containing the message, if available. */
  ConversationId?: string | null;
  /** Conversation detail (message) ID, if available. */
  ConversationDetailId?: string | null;
  /** Angular injector from the host surface, allowing handlers to resolve DI tokens when needed. */
  Injector?: Injector | null;
  /** Active MemberJunction metadata/data provider for the surface, if explicitly scoped. */
  Provider?: IMetadataProvider | null;
}

/**
 * Structured outcome returned by a {@link BaseActionableCommandHandler} execution.
 */
export interface UICommandExecutionResult {
  /** Whether the client workflow completed successfully. */
  Success: boolean;
  /** Optional status or error message shown inline when `Success === false` (or for diagnostics). */
  Message?: string;
  /** Optional replacement button label rendered in the completed state (e.g. `'Permissions Granted'`). */
  CompletedLabel?: string;
  /** When true and `command.onSuccessPrompt` is present, triggers a follow-up conversation turn. */
  ShouldTriggerFollowUp?: boolean;
  /** Optional domain-specific payload returned by the handler. */
  Data?: Record<string, unknown>;
}

/**
 * Abstract base class for client-side `invoke:handler` actionable command handlers.
 *
 * Feature modules and OpenApps register concrete subclasses via MemberJunction's standard
 * `@RegisterClass(BaseActionableCommandHandler, '<namespaced:key>')` decorator so generic
 * conversation UI components remain 100% domain-agnostic.
 */
export abstract class BaseActionableCommandHandler {
  public abstract Execute(context: UICommandExecutionContext): Promise<UICommandExecutionResult>;
}
