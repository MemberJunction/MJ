import { InjectionToken, type Type } from '@angular/core';

/**
 * InjectionToken carrying the `MJDataViewerComponent` class reference for recursive
 * master-detail nesting without creating a circular ESM module cycle between
 * `data-viewer.component.ts` and `grid-row-detail-composer.component.ts`.
 */
export const MJ_DATA_VIEWER_COMPONENT_TOKEN = new InjectionToken<Type<unknown>>(
  'MJ_DATA_VIEWER_COMPONENT_TOKEN',
);
