import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runEditableErdAndLiveDiagramsCheck } from './editable-erd-and-live-diagrams.check.mjs';

describe('Editable Custom ERDs & Live Data-Bound Diagrams Integration Check (SQL Server & PostgreSQL)', () => {
    for (const platform of ['sqlserver', 'postgresql']) {
        it(`verifies Feature A (ERD capture/incremental layout/drift/refresh), Feature B (FLS/RLS negative security + reorg durability), CRDT guard, and frozen snapshot projection on ${platform}`, async () => {
            const result = await runEditableErdAndLiveDiagramsCheck(platform);
            assert.equal(result.passed, true);
            assert.equal(result.platform, platform);
            assert.ok(result.assertionsPassed >= 30, `Expected >= 30 assertions, got ${result.assertionsPassed}`);
        });
    }
});
