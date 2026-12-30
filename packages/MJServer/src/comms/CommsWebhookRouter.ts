/**
 * @fileoverview Pluggable public communication webhook router mounted strictly via `ApiRoute()`.
 *
 * Serves `POST /comms/webhooks/:provider` and `POST /comms/webhooks/:provider/:credentialId`
 * (prefixed by `MJAPI_BASE_PATH` via {@link ApiRoute}).
 *
 * @module @memberjunction/server/comms/CommsWebhookRouter
 */
import type { Application } from 'express';
import { ApiRoute } from '../apiRoot.js';
import { configInfo } from '../config.js';
import { CreateGlobalCorsMiddleware } from '../globalCors.js';
import {
    COMMS_WEBHOOKS_MOUNT_PATH,
    CommsWebhookRouterCore,
    CreateCommsWebhookRouter,
    type CommsWebhookDispatchResponse,
    type CommsWebhookProviderAdapter,
    type CommsWebhookRequestContext,
    type CommsWebhookRouterOptions,
    type DynamicWebhookProviderResolution,
} from './CommsWebhookRouterCore.js';

export {
    COMMS_WEBHOOKS_MOUNT_PATH,
    CreateCommsWebhookRouter,
    type CommsWebhookDispatchResponse,
    type CommsWebhookProviderAdapter,
    type CommsWebhookRequestContext,
    type CommsWebhookRouterOptions,
    type DynamicWebhookProviderResolution,
};

/**
 * Pluggable Express router for `POST /comms/webhooks/:provider` and
 * `POST /comms/webhooks/:provider/:credentialId`, mounted strictly through {@link ApiRoute}.
 */
export class CommsWebhookRouter extends CommsWebhookRouterCore {
    /**
     * Mounts this webhook router onto `app` strictly via {@link ApiRoute} at
     * `ApiRoute('/comms/webhooks')`, ensuring `MJAPI_BASE_PATH` is always respected.
     */
    public Mount(app: Application): string {
        const mountPath = ApiRoute(COMMS_WEBHOOKS_MOUNT_PATH);
        app.use(mountPath, CreateGlobalCorsMiddleware(configInfo.cors), this.Router);
        return mountPath;
    }
}

/** Mounts a {@link CommsWebhookRouter} onto `app` strictly via {@link ApiRoute}. */
export function MountCommsWebhookRouter(app: Application, options: CommsWebhookRouterOptions = {}): string {
    return new CommsWebhookRouter(options).Mount(app);
}
