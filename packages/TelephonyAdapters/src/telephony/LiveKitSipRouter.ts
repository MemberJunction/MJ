/**
 * @fileoverview Express wiring for the LiveKit SIP ingress.
 *
 * Delegates webhook verification and asynchronous dispatching directly to
 * `@memberjunction/livekit-room-server`'s {@link HandleLiveKitWebhookHttp} so all
 * signature checks, raw-body enforcement, and 200 fast-ack logic live in one shared
 * canonical implementation alongside MJServer's `ApiRoute('/livekit/webhook')`.
 *
 * @module @memberjunction/telephony-adapters
 */

import { Router, raw, type Request, type Response } from 'express';
import { LogError } from '@memberjunction/core';
import {
    HandleLiveKitWebhookHttp,
    LiveKitWebhookDispatcher,
    type LiveKitRoomWebhookEvent,
    type LiveKitWebhookParser,
} from '@memberjunction/livekit-room-server';
import type { LiveKitSipSettings } from '../types.js';
import { ResolveInboundContext } from './runAsIdentity.js';
import type { LiveKitSipTelephonyService } from './LiveKitSipTelephonyService.js';

/** The legacy server-extension mount path for LiveKit SIP. Preferred canonical route is `ApiRoute('/livekit/webhook')`. */
export const LIVEKIT_SIP_MOUNT_PATH = '/telephony/livekit-sip';

/** The largest webhook body accepted. LiveKit's events are small; anything near this is not one. */
const WEBHOOK_BODY_LIMIT = '256kb';

/** What the webhook route needs from the service (a structural subset, so tests inject a fake). */
export type LiveKitSipServiceLike = Pick<LiveKitSipTelephonyService, 'HandleWebhookEvent' | 'RefuseInboundCall'>;

/** Dispatches a single verified LiveKit webhook event into {@link LiveKitSipTelephonyService} using the configured run-as identity. */
export async function DispatchLiveKitSipWebhookEvent(
    service: LiveKitSipServiceLike,
    settings: LiveKitSipSettings,
    event: LiveKitRoomWebhookEvent,
): Promise<void> {
    const context = ResolveInboundContext(settings.inboundRunAsUserEmail);
    if (!context.Ok) {
        // Only a new call needs a principal; room_finished and other events are cheap and harmless without one.
        if (event.Event === 'participant_joined' && event.IsSipParticipant) {
            LogError(`[Telephony][LiveKitSip] inbound call in ${event.RoomName} refused: ${context.Reason}`);
            await service.RefuseInboundCall(event);
        }
        return;
    }
    try {
        await service.HandleWebhookEvent(event, context.User, context.Provider);
    } catch (e) {
        LogError(`[Telephony][LiveKitSip] handling ${event.Event} for ${event.RoomName} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
}

/** Creates the public router carrying the legacy `/webhook` route delegating to `@memberjunction/livekit-room-server`. */
export function CreateLiveKitSipRouter(service: LiveKitSipServiceLike, parser: Pick<LiveKitWebhookParser, 'Parse'>, settings: LiveKitSipSettings): Router {
    const router = Router();
    router.post('/webhook', raw({ type: () => true, limit: WEBHOOK_BODY_LIMIT }), (req, res) => {
        void HandleLiveKitWebhook(service, parser, settings, req, res);
    });
    return router;
}

/** Handles one webhook delivery by delegating verification and fast 200 acknowledgement to {@link HandleLiveKitWebhookHttp}. */
export async function HandleLiveKitWebhook(
    service: LiveKitSipServiceLike,
    parser: Pick<LiveKitWebhookParser, 'Parse'>,
    settings: LiveKitSipSettings,
    req: Request,
    res: Response,
): Promise<void> {
    const dispatcher = LiveKitWebhookDispatcher.Instance;
    dispatcher.SetSipHandler((event) => DispatchLiveKitSipWebhookEvent(service, settings, event));
    await HandleLiveKitWebhookHttp(req, res, {
        Parser: parser as LiveKitWebhookParser,
        Dispatcher: dispatcher,
        DispatchAsync: false,
    });
}
