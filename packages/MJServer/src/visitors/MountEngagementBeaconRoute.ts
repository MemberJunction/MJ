/**
 * @fileoverview Mounts the PublicEdgeGuard-protected engagement beacon router on an Express
 * `Application` strictly through {@link ApiRoute} (`check:api-root` compliant).
 *
 * Kept separate from `EngagementBeaconRouter.ts` so router factories remain importable without
 * triggering `config.ts` database validation during module load.
 *
 * @module @memberjunction/server/visitors
 */

import type { Application } from 'express';
import { ApiRoute } from '../apiRoot.js';
import {
    CreateEngagementBeaconRouter,
    ENGAGEMENT_BEACON_MOUNT_PATH,
    type EngagementBeaconRouterOptions,
} from './EngagementBeaconRouter.js';

/**
 * Mounts the PublicEdgeGuard-protected engagement event beacon router on `app` strictly
 * through {@link ApiRoute}, honoring `MJAPI_BASE_PATH`.
 */
export function MountEngagementBeaconRoute(
    app: Application,
    options: EngagementBeaconRouterOptions = {},
): string {
    const mountPath = ApiRoute(ENGAGEMENT_BEACON_MOUNT_PATH);
    app.use(mountPath, CreateEngagementBeaconRouter(options));
    return mountPath;
}
