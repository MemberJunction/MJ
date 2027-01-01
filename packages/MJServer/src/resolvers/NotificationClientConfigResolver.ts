import { Arg, Ctx, Field, Mutation, ObjectType, Query, Resolver } from 'type-graphql';
import { UserInfo } from '@memberjunction/core';
import {
  NotificationEngine,
  NotificationPresenceTracker,
  type ClientPresenceKind,
  type NotificationPrivacyMode,
} from '@memberjunction/notifications';
import { AppContext } from '../types.js';
import { ResolverBase } from '../generic/ResolverBase.js';

const ALLOWED_CLIENT_KINDS = new Set<ClientPresenceKind>(['desktop', 'browser', 'mobile']);

/**
 * Public client-safe notification configuration returned by `GetNotificationClientConfig`.
 * Never includes private VAPID keys or provider secrets.
 */
@ObjectType()
export class NotificationClientConfigResult {
  @Field(() => Boolean)
  WebPushEnabled: boolean;

  @Field(() => String, { nullable: true })
  VapidPublicKey: string | null;

  @Field(() => String)
  MinPrivacyMode: NotificationPrivacyMode;
}

@ObjectType()
export class ReportNotificationClientPresenceResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}

@Resolver()
export class NotificationClientConfigResolver extends ResolverBase {
  /**
   * Returns client-safe notification bootstrap config (whether closed-tab Browser Web Push
   * is enabled, the VAPID public key for `PushManager.subscribe`, and the org-wide minimum
   * lock-screen privacy floor). Requires an authenticated caller.
   */
  @Query(() => NotificationClientConfigResult)
  async GetNotificationClientConfig(@Ctx() ctx: AppContext): Promise<NotificationClientConfigResult> {
    const caller = ctx.userPayload?.userRecord as UserInfo | undefined;
    if (!caller?.ID) {
      throw new Error('User is not authenticated');
    }
    const webPush = NotificationEngine.ResolveWebPushClientConfig();
    return {
      WebPushEnabled: webPush.WebPushEnabled,
      VapidPublicKey: webPush.VapidPublicKey,
      MinPrivacyMode: NotificationEngine.ResolveMinPrivacyMode(),
    };
  }

  /**
   * Records or clears the authenticated caller's client presence heartbeat (DesktopApp, Browser,
   * or Mobile) for Decision A5 cross-device smart suppression.
   *
   * SECURITY: Always derives `UserID` exclusively from `ctx.userPayload.userRecord.ID` — never
   * from client input — so no caller can suppress another user's notifications.
   */
  @Mutation(() => ReportNotificationClientPresenceResult)
  async ReportNotificationClientPresence(
    @Ctx() ctx: AppContext,
    @Arg('SessionID', () => String) sessionID: string,
    @Arg('ClientKind', () => String) clientKind: string,
    @Arg('Focused', () => Boolean) focused: boolean,
    @Arg('Disconnected', () => Boolean, { nullable: true }) disconnected?: boolean | null,
  ): Promise<ReportNotificationClientPresenceResult> {
    const caller = ctx.userPayload?.userRecord as UserInfo | undefined;
    if (!caller?.ID) {
      throw new Error('User is not authenticated');
    }
    const trimmedSession = sessionID.trim();
    if (!trimmedSession) {
      return { Success: false, ErrorMessage: 'SessionID is required.' };
    }
    const normalizedKind = clientKind.trim().toLowerCase() as ClientPresenceKind;
    if (!ALLOWED_CLIENT_KINDS.has(normalizedKind)) {
      return { Success: false, ErrorMessage: 'ClientKind must be desktop, browser, or mobile.' };
    }
    if (disconnected === true) {
      NotificationPresenceTracker.Instance.RemoveSession(caller.ID, trimmedSession);
    } else {
      NotificationPresenceTracker.Instance.RecordActivity({
        UserID: caller.ID,
        SessionID: trimmedSession,
        ClientKind: normalizedKind,
        Focused: focused === true,
      });
    }
    return { Success: true };
  }
}
