import { RequiresSubclass } from '@memberjunction/global';
import type { UserInfo } from '@memberjunction/core';

/**
 * UI contribution slot names exposed strictly ABOVE the Unified Inbox primitive.
 */
export type InboxUISlotName = 'TopBannerSlot' | 'InlineThreadSlot' | 'RightRailSlot';

/**
 * Typed Inbox lifecycle events subscribed by optional agent extensions.
 */
export type InboxEventName =
  | 'MessageArrived'
  | 'ThreadIdle'
  | 'ExternalAudienceDetected'
  | 'EntityMentioned'
  | 'SpaceGrantRevoked'
  | 'PromotionCompleted';

/**
 * Principal-scoped context handed to an agent extension when computing a UI slot payload.
 */
export interface InboxSlotContext {
  ThreadID?: string | null;
  Subject?: string | null;
  IsExternalAudience?: boolean;
}

/**
 * Declarative UI contribution payload rendered inside an Inbox slot.
 * Returning `null` yields 0px UI footprint.
 */
export interface InboxSlotContribution {
  ExtensionDriverClass: string;
  Slot: InboxUISlotName;
  Title: string;
  Summary?: string;
  Severity?: 'Info' | 'Warning' | 'Action';
  Payload?: Record<string, string | number | boolean | null>;
}

/**
 * Event payload dispatched to subscribed {@link BaseInboxAgentExtension} plugins.
 */
export interface InboxHookEvent {
  EventName: InboxEventName;
  ThreadID: string;
  MessageID?: string | null;
  OccurredAt: string;
  Metadata?: Record<string, string | number | boolean | null>;
}

/**
 * Restricted principal-scoped tool surface handed to extensions on events.
 * Intentionally omits silent send, delete, or shared-snapshot promotion.
 */
export interface PrincipalScopedInboxTools {
  ProposeDraft(threadId: string, bodyPlainText: string): Promise<{ DraftMessageID: string }>;
  ApplyTag(threadId: string, tagName: string): Promise<void>;
  SnoozeThread(threadId: string, untilIso: string): Promise<void>;
}

/**
 * Non-System user context required across every Inbox plugin call.
 */
export interface InboxPrincipalContext {
  readonly UserID: string;
  readonly ContextUser: UserInfo;
  readonly IsSystem: false;
}

/** Constructs a validated non-System {@link InboxPrincipalContext} for a calling user. */
export function CreatePrincipalContext(user: UserInfo): InboxPrincipalContext {
  if (!user || !user.ID) {
    throw new Error('Inbox operations require an authenticated non-System user.');
  }
  return {
    UserID: user.ID,
    ContextUser: user,
    IsSystem: false,
  };
}

/**
 * Axis 4 Plugin Base Class — Agent Extensions strictly ABOVE the Unified Inbox primitive.
 * When zero rows are enabled in `MJ: Inbox Agent Extensions`, zero calls run and 0px renders.
 */
@RequiresSubclass()
export abstract class BaseInboxAgentExtension {
  public abstract readonly DriverClass: string;
  public abstract readonly UISlots: ReadonlyArray<InboxUISlotName>;
  public abstract readonly SubscribedEvents: ReadonlyArray<InboxEventName>;

  public abstract GetSlotContribution(
    principal: InboxPrincipalContext,
    slot: InboxUISlotName,
    context: InboxSlotContext,
  ): Promise<InboxSlotContribution | null>;

  public abstract OnInboxEvent(
    principal: InboxPrincipalContext,
    event: InboxHookEvent,
    tools: PrincipalScopedInboxTools,
  ): Promise<void>;
}
