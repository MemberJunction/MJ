import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateReleaseContract, validateRepoReleaseContract } from '../check-release-contract.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('check-release-contract CI script', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mj-check-release-contract-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('validates the Core MJ mj-release.json, runbookPath, and schemas/mj-release.schema.json', () => {
    const res = validateRepoReleaseContract(REPO_ROOT);
    expect(res.ok, res.errors.join('\n')).toBe(true);
  });

  it('validates an embedded release block in a third-party mj-app.json', () => {
    mkdirSync(path.join(tempDir, 'docs'), { recursive: true });
    writeFileSync(path.join(tempDir, 'docs', 'RELEASE_RUNBOOK.md'), '# Runbook\n');
    writeFileSync(
      path.join(tempDir, 'mj-app.json'),
      JSON.stringify({
        name: 'acme-widgets',
        schema: { name: 'acme_widgets' },
        release: {
          schemaVersion: '1.0',
          topoDependencies: ['core-mj'],
          metadataSync: {
            enabled: true,
            includedDirs: ['metadata'],
            migrationsDir: 'migrations',
          },
          certification: { enabled: true },
          publish: {
            strategy: 'changesets-npm',
            dryRunOnly: true,
            hitlPolicy: { edge: 'pr-approval', lts: 'github-issue' },
          },
          backport: { enabled: false, ltsBranches: [] },
          runbookPath: 'docs/RELEASE_RUNBOOK.md',
        },
      }),
    );

    const res = validateRepoReleaseContract(tempDir);
    expect(res.ok, res.errors.join('\n')).toBe(true);
  });

  it('rejects identity mismatch on both embedded release block and standalone mj-release.json (M5)', () => {
    writeFileSync(
      path.join(tempDir, 'mj-app.json'),
      JSON.stringify({ name: 'acme-widgets', schema: { name: 'acme_widgets' } }),
    );
    writeFileSync(
      path.join(tempDir, 'mj-release.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        repoType: 'open-app',
        appName: 'wrong-name',
        schema: 'wrong_schema',
        topoDependencies: ['core-mj'],
        metadataSync: { enabled: false, includedDirs: [], migrationsDir: 'migrations' },
        certification: { enabled: false },
        publish: { strategy: 'none', hitlPolicy: { edge: 'pr-approval', lts: 'github-issue' } },
        backport: { enabled: false, ltsBranches: [] },
      }),
    );

    const res = validateRepoReleaseContract(tempDir);
    expect(res.ok).toBe(false);
    expect(res.errors.join('\n')).toContain('mj-release.json.appName');
    expect(res.errors.join('\n')).toContain('mj-release.json.schema');
  });

  it('fails cleanly when --file points to a nonexistent file instead of falling back to mj-app.json (L7)', () => {
    writeFileSync(path.join(tempDir, 'mj-app.json'), JSON.stringify({ name: 'acme-widgets' }));
    const res = validateRepoReleaseContract(tempDir, 'does-not-exist.json');
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toContain('Explicit release contract file not found');
  });

  it('rejects unknown fields, path traversal, open-app missing schema, non-slug topoDependencies, and invalid LTS policy', () => {
    const errors = validateReleaseContract({
      schemaVersion: '1.0',
      repoType: 'open-app',
      topoDependencies: ['@bad/npm-scope'],
      bogusField: 1,
      metadataSync: { enabled: true, includedDirs: [], migrationsDir: '../escape' },
      certification: { enabled: false },
      publish: { strategy: 'none', hitlPolicy: { edge: 'pr-approval', lts: 'pr-approval' } },
      backport: { enabled: false, ltsBranches: [] },
    });
    const joined = errors.join('\n');
    expect(joined).toContain('bogusField');
    expect(joined).toContain('topoDependencies[0]');
    expect(joined).toContain('metadataSync.includedDirs');
    expect(joined).toContain('metadataSync.migrationsDir');
    expect(joined).toContain('publish.hitlPolicy.lts');
    expect(joined).toContain('schema: required');
  });
});
