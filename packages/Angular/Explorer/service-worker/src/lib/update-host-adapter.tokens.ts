import { InjectionToken, inject } from '@angular/core';
import type { UpdateHostAdapter } from '@memberjunction/interactive-component-types';
import { SwUpdateHostAdapter } from './sw-update-host-adapter';

export {
    UPDATE_HOST_ADAPTER_CONFIG,
    type UpdateHostAdapterConfig,
} from './update-host-adapter.config';

/**
 * Primary DI token for the unified host update adapter.
 * Defaults to {@link SwUpdateHostAdapter} in Web Explorer; Desktop (Electron)
 * and Mobile shells override this token in their root providers.
 */
export const UPDATE_HOST_ADAPTER = new InjectionToken<UpdateHostAdapter>('MJ_UPDATE_HOST_ADAPTER', {
    providedIn: 'root',
    factory: () => inject(SwUpdateHostAdapter).ToUpdateHostAdapter(),
});
