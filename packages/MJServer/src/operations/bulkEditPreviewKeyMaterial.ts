/**
 * @fileoverview Lightweight GlobalObjectStore slot for Bulk Edit dry-run preview token key material.
 * Kept separate from EntityBulkExecuteFieldRulesOperation.ts so config.ts can register key
 * material without pulling RecordSetProcessor / Actions into light config-only module graphs.
 *
 * @module @memberjunction/server
 */

import { GetGlobalObjectStore } from '@memberjunction/global';

export const PREVIEW_TOKEN_SECRET_STORE_KEY = '__MJ_BULK_EDIT_PREVIEW_TOKEN_SECRET__';
export const PREVIEW_TOKEN_KEY_MATERIAL_STORE_KEY = '__MJ_BULK_EDIT_PREVIEW_KEY_MATERIAL__';

/** Server key material registered from mj.config.cjs during LoadConfig(). */
export interface BulkEditPreviewKeyMaterialConfig {
    ConfiguredSecret?: string;
    FallbackKeyMaterial?: string;
}

/**
 * Registers stable key material from mj.config.cjs (bulkEdit.previewTokenSecret or fallback
 * server signing/API key material) so load-balanced MJAPI nodes verify preview tokens identically.
 */
export function RegisterBulkEditPreviewTokenKeyMaterial(config: BulkEditPreviewKeyMaterialConfig): void {
    const store = GetGlobalObjectStore();
    store[PREVIEW_TOKEN_KEY_MATERIAL_STORE_KEY] = config;
    delete store[PREVIEW_TOKEN_SECRET_STORE_KEY];
}
