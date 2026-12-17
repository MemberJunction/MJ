import { GetGlobalObjectStore } from '@memberjunction/global';

/**
 * Pure high-churn telemetry and log entities excluded from browser `CACHE_INVALIDATION_TOPIC`
 * broadcasts and peer-invalidation fan-out by default. Browsers do not maintain live dataset
 * caches for these tables, and broadcasting every AI run step, prompt run, audit log, or queue
 * write rapidly wraps the catch-up ring buffer and triggers unnecessary `RequiresFullRefresh` storms.
 *
 * Hosts and Open Apps can extend this list via:
 * - `cacheSettings.broadcast.additionalExcludedEntities` in `mj.config.cjs` (unioned with defaults),
 * - `cacheSettings.broadcast.excludedEntities` in `mj.config.cjs` (explicit override of the base list), or
 * - {@link RegisterBroadcastExcludedEntities} programmatically at server startup.
 */
export const DEFAULT_BROADCAST_EXCLUDED_ENTITIES: readonly string[] = Object.freeze([
    'MJ: Audit Logs',
    'MJ: Record Changes',
    'MJ: Error Logs',
    'MJ: User Record Logs',
    'MJ: AI Agent Run Steps',
    'MJ: AI Prompt Runs',
    'MJ: Work Queue Messages',
    'MJ: Work Queue Deliveries',
    'MJ: Engagement Events',
]);

const GLOBAL_EXCLUDED_ENTITIES_KEY = '___MJ_BROADCAST_EXCLUDED_ENTITIES___';

function getGlobalExcludedSet(): Set<string> {
    const store = GetGlobalObjectStore();
    if (!store[GLOBAL_EXCLUDED_ENTITIES_KEY]) {
        store[GLOBAL_EXCLUDED_ENTITIES_KEY] = new Set<string>();
    }
    return store[GLOBAL_EXCLUDED_ENTITIES_KEY] as Set<string>;
}

/**
 * Programmatically registers additional entity names whose `BaseEntity` save/delete events
 * should be excluded from browser cache invalidation broadcasts. Designed for downstream
 * Open App server packages (`@mj-biz-apps/*`) to register their own high-churn telemetry
 * entities at startup without requiring hosts to copy-paste MJ's built-in defaults.
 */
export function RegisterBroadcastExcludedEntities(entityNames: readonly string[]): void {
    const set = getGlobalExcludedSet();
    for (const rawName of entityNames) {
        if (typeof rawName !== 'string') {
            continue;
        }
        const normalized = rawName.trim().toLowerCase();
        if (normalized.length > 0) {
            set.add(normalized);
        }
    }
}

/**
 * Returns the normalized (lowercased) entity names registered programmatically via
 * {@link RegisterBroadcastExcludedEntities}.
 */
export function GetRegisteredBroadcastExcludedEntities(): string[] {
    return Array.from(getGlobalExcludedSet());
}

/**
 * Returns `true` when `entityName` (case-insensitive) was registered via
 * {@link RegisterBroadcastExcludedEntities}.
 */
export function IsRegisteredBroadcastExcludedEntity(entityName: string): boolean {
    return getGlobalExcludedSet().has((entityName ?? '').trim().toLowerCase());
}

/**
 * Clears programmatically registered broadcast exclusions. Intended for unit tests.
 */
export function ClearRegisteredBroadcastExcludedEntities(): void {
    getGlobalExcludedSet().clear();
}
