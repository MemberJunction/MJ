/**
 * @fileoverview Parity test verifying that seeded defaults and operator documentation in
 * `metadata/application-settings/.canon-review-and-clustering-settings.json` match the TypeScript
 * defaults for `canon.nearDuplicate.*` and `canon.reviewQueue.*` (Finding 1266).
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    CANON_NEAR_DUPLICATE_SETTING_KEYS,
    DEFAULT_MAX_DIRECT_DBSCAN_CONCEPTS,
    DEFAULT_MAX_SHARED_TOKEN_FREQUENCY_RATIO,
} from '../canon/CanonNearDuplicateConceptFinder';
import {
    CANON_REVIEW_CLUSTER_SETTING_KEYS,
    DEFAULT_CANON_CLUSTER_EPSILON,
    DEFAULT_CANON_CLUSTER_MIN_POINTS,
    DEFAULT_CANON_MAX_BATCH_SETTLE_SIZE,
} from '../canon/CanonReviewRequestClustererHelpers';

interface ApplicationSettingSeedRow {
    readonly fields: {
        readonly ApplicationID: string | null;
        readonly Name: string;
        readonly Value: string;
        readonly Comments?: string;
    };
    readonly primaryKey: {
        readonly ID: string;
    };
    readonly deleteRecord?: {
        readonly delete?: boolean;
    };
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const SEED_PATH = path.join(REPO_ROOT, 'metadata/application-settings/.canon-review-and-clustering-settings.json');

describe('Canon Review Queue & Near-Duplicate Settings Default Parity (Finding 1266)', () => {
    const rows = JSON.parse(readFileSync(SEED_PATH, 'utf8')) as ApplicationSettingSeedRow[];
    const liveByName = new Map(
        rows.filter((r) => r.deleteRecord?.delete !== true).map((r) => [r.fields.Name, r]),
    );

    it('matches seeded numeric defaults for canon.nearDuplicate.* and canon.reviewQueue.*', () => {
        const expectedDefaults: Array<readonly [string, number]> = [
            [CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts, DEFAULT_MAX_DIRECT_DBSCAN_CONCEPTS],
            [CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio, DEFAULT_MAX_SHARED_TOKEN_FREQUENCY_RATIO],
            [CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterEpsilon, DEFAULT_CANON_CLUSTER_EPSILON],
            [CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterMinPoints, DEFAULT_CANON_CLUSTER_MIN_POINTS],
            [CANON_REVIEW_CLUSTER_SETTING_KEYS.MaxBatchSettleSize, DEFAULT_CANON_MAX_BATCH_SETTLE_SIZE],
        ];

        for (const [key, expectedDefault] of expectedDefaults) {
            const row = liveByName.get(key);
            expect(row, `Missing seeded metadata row for '${key}'`).toBeDefined();
            expect(row!.fields.ApplicationID).toBe('@lookup:MJ: Applications.Name=Knowledge Hub');
            expect(row!.primaryKey.ID).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
            expect(Number(row!.fields.Value), `Seeded default mismatch for '${key}'`).toBe(expectedDefault);
            expect(row!.fields.Comments ?? '').toContain('Who may change:');
            expect(row!.fields.Comments ?? '').toContain('At limit:');
        }
    });
});
