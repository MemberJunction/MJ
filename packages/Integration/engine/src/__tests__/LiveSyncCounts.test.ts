/**
 * Verifies the live sync-progress contract across SyncProgress, SyncProgressSnapshot,
 * SyncProgressAggregator, and IntegrationEngine:
 *
 * - SyncProgressSnapshot exposes every outcome counter (Created, Updated, Deleted, Skipped, Errored).
 * - SyncProgress carries optional per-map outcome counters so live snapshots update mid-batch.
 * - mergeResult() stays pure and never mutates the run-level progress snapshot directly.
 * - applyRunProgress() feeds SyncProgressAggregator and persists via RunOwnershipService.WriteProgress().
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ENGINE = readFileSync(join(__dirname, '..', 'IntegrationEngine.ts'), 'utf-8');
const TYPES = readFileSync(join(__dirname, '..', 'types.ts'), 'utf-8');

function interfaceBody(name: string): string {
  const i = TYPES.indexOf(`export interface ${name}`);
  expect(i, `${name} not found`).toBeGreaterThan(-1);
  return TYPES.slice(i, TYPES.indexOf('}', i));
}

function methodBody(sig: string): string {
  const i = ENGINE.indexOf(sig);
  expect(i, `${sig} not found`).toBeGreaterThan(-1);
  return ENGINE.slice(i, ENGINE.indexOf('\n    }', i));
}

describe('the live snapshot carries every outcome counter', () => {
  it('declares all outcome counters on SyncProgressSnapshot, including Skipped and Deleted', () => {
    const t = interfaceBody('SyncProgressSnapshot');
    for (const f of ['RecordsCreated', 'RecordsUpdated', 'RecordsDeleted', 'RecordsErrored', 'RecordsSkipped']) {
      expect(t).toContain(f);
    }
  });

  it('exposes optional per-map outcome counters on SyncProgress for live mid-batch reporting', () => {
    const t = interfaceBody('SyncProgress ');
    for (const f of [
      'EntityMapID',
      'EntityName',
      'Phase',
      'RecordsCreatedInCurrentMap',
      'RecordsUpdatedInCurrentMap',
      'RecordsDeletedInCurrentMap',
      'RecordsSkippedInCurrentMap',
      'RecordsErroredInCurrentMap',
      'MapCompleted',
    ]) {
      expect(t).toContain(f);
    }
  });
});

describe('SyncProgressAggregator feeds the snapshot while mergeResult stays pure', () => {
  it('applyRunProgress updates the per-run aggregator and persists via WriteProgress', () => {
    const body = methodBody('private applyRunProgress(');
    expect(body).toContain('progressAggregator.Apply(');
    expect(body).toContain('progressAggregator.WriteInto(');
    expect(body).toContain('WriteProgress(');
  });

  it('mergeResult does not mutate progressSnapshot (prevents bidirectional single-map clobber)', () => {
    const body = methodBody('private mergeResult(');
    expect(body).not.toContain('progressSnapshot');
    expect(body).not.toContain('WriteProgress(');
  });
});
