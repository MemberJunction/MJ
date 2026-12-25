/**
 * Parity test (Opus H3/M12/L11): feeds identical valid and invalid fixtures through:
 *   1. Ajv 8 compiling `schemas/mj-release.schema.json` (JSON Schema Draft 2020-12)
 *   2. Zod `ValidateReleaseContractObject` from `@memberjunction/open-app-engine`
 *   3. Standalone CI validator `.github/scripts/check-release-contract.mjs`
 * and asserts 100% identical accept/reject verdicts across every fixture.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { ValidateReleaseContractObject } from '@memberjunction/open-app-engine';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const SCHEMA_PATH = path.join(REPO_ROOT, 'schemas', 'mj-release.schema.json');
const CI_SCRIPT_PATH = path.join(REPO_ROOT, '.github', 'scripts', 'check-release-contract.mjs');

function baseValidOpenApp(): Record<string, unknown> {
  return {
    schemaVersion: '1.0',
    repoType: 'open-app',
    appName: 'acme-crm',
    schema: 'acme_crm',
    topoDependencies: ['core-mj', 'acme-common'],
    metadataSync: {
      enabled: true,
      includedDirs: ['metadata'],
      excludedOptionalDirs: ['metadata-optional/demo'],
      holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
      tagPattern: '@acme/crm@*',
      migrationsDir: 'migrations',
      pgMigrationsDir: 'migrations-pg',
      pgConvert: true,
      splitMaxLines: 5000,
      verifyCodeGenNoDrift: true,
      versionSource: 'mj-app.json',
    },
    certification: {
      enabled: true,
      worldManifestPath: 'world-manifest.acme-crm.json',
      testSuites: { deterministic: 'acme-crm-integration', mjBench: false },
      estateCertifyConfig: 'ci/estate.json',
    },
    publish: {
      strategy: 'changesets-npm',
      dryRunOnly: true,
      credentialRef: 'NPM_OIDC_TRUSTED_PUBLISHER',
      hitlPolicy: { edge: 'pr-approval', lts: 'github-issue' },
    },
    backport: {
      enabled: false,
      ltsBranches: [],
      labels: [],
      autoProposeCategories: ['security'],
    },
    runbookPath: 'docs/RELEASE_RUNBOOK.md',
  };
}

describe('Release contract 3-way parity (JSON Schema Ajv2020 vs Zod vs CI script)', () => {
  it('agrees on accept/reject across all valid and invalid fixtures', async () => {
    const schemaDoc = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as Record<string, unknown>;
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    const ajvValidate = ajv.compile(schemaDoc);
    const ciModule = (await import(pathToFileURL(CI_SCRIPT_PATH).href)) as {
      validateReleaseContract: (obj: unknown, opts?: { embedded?: boolean }) => string[];
    };

    const rootContract = JSON.parse(readFileSync(path.join(REPO_ROOT, 'mj-release.json'), 'utf8')) as Record<string, unknown>;

    const cases: Array<{ Name: string; Input: Record<string, unknown>; ExpectedValid: boolean }> = [
      { Name: 'Core MJ root mj-release.json', Input: rootContract, ExpectedValid: true },
      { Name: 'Valid third-party Open App with custom tagPattern', Input: baseValidOpenApp(), ExpectedValid: true },
      {
        Name: 'Tool repo with metadataSync disabled and empty includedDirs',
        Input: {
          ...baseValidOpenApp(),
          repoType: 'tool',
          schema: undefined,
          topoDependencies: [],
          metadataSync: { enabled: false, includedDirs: [], migrationsDir: 'migrations' },
        },
        ExpectedValid: true,
      },
      {
        Name: 'Reject path traversal in migrationsDir',
        Input: {
          ...baseValidOpenApp(),
          metadataSync: { ...(baseValidOpenApp()['metadataSync'] as Record<string, unknown>), migrationsDir: '../escape' },
        },
        ExpectedValid: false,
      },
      {
        Name: 'Reject path traversal in runbookPath',
        Input: { ...baseValidOpenApp(), runbookPath: 'docs/../../secret.md' },
        ExpectedValid: false,
      },
      {
        Name: 'Reject embedded newline in credentialRef (L11)',
        Input: {
          ...baseValidOpenApp(),
          publish: { ...(baseValidOpenApp()['publish'] as Record<string, unknown>), credentialRef: 'TOKEN\nINJECT' },
        },
        ExpectedValid: false,
      },
      {
        Name: 'Reject embedded newline in migrationsDir (L11)',
        Input: {
          ...baseValidOpenApp(),
          metadataSync: { ...(baseValidOpenApp()['metadataSync'] as Record<string, unknown>), migrationsDir: 'migrations\n/v1' },
        },
        ExpectedValid: false,
      },
      {
        Name: 'Reject leading dash in tagPattern (M-R2-5)',
        Input: {
          ...baseValidOpenApp(),
          metadataSync: { ...(baseValidOpenApp()['metadataSync'] as Record<string, unknown>), tagPattern: '--all' },
        },
        ExpectedValid: false,
      },
      {
        Name: 'Reject whitespace in tagPattern (M-R2-5)',
        Input: {
          ...baseValidOpenApp(),
          metadataSync: { ...(baseValidOpenApp()['metadataSync'] as Record<string, unknown>), tagPattern: 'v* bad' },
        },
        ExpectedValid: false,
      },
      {
        Name: 'Reject open-app with missing schema when metadataSync.enabled is true',
        Input: (() => {
          const c = baseValidOpenApp();
          delete c['schema'];
          return c;
        })(),
        ExpectedValid: false,
      },
      {
        Name: 'Reject open-app using reserved __mj schema',
        Input: { ...baseValidOpenApp(), schema: '__mj' },
        ExpectedValid: false,
      },
      {
        Name: 'Reject >63-char SQL schema name',
        Input: { ...baseValidOpenApp(), schema: 'a'.repeat(64) },
        ExpectedValid: false,
      },
      {
        Name: 'Reject non-slug topoDependencies (npm scope)',
        Input: { ...baseValidOpenApp(), topoDependencies: ['@memberjunction/core'] },
        ExpectedValid: false,
      },
      {
        Name: 'Reject leading/trailing whitespace in credentialRef',
        Input: {
          ...baseValidOpenApp(),
          publish: { ...(baseValidOpenApp()['publish'] as Record<string, unknown>), credentialRef: ' SECRET ' },
        },
        ExpectedValid: false,
      },
      {
        Name: 'Reject non-github-issue LTS HITL policy',
        Input: {
          ...baseValidOpenApp(),
          publish: {
            ...(baseValidOpenApp()['publish'] as Record<string, unknown>),
            hitlPolicy: { edge: 'pr-approval', lts: 'pr-approval' },
          },
        },
        ExpectedValid: false,
      },
      {
        Name: 'Reject unknown top-level property',
        Input: { ...baseValidOpenApp(), strayKey: 123 },
        ExpectedValid: false,
      },
    ];

    for (const tc of cases) {
      const cleanInput = JSON.parse(JSON.stringify(tc.Input)) as unknown;
      const ajvOk = Boolean(ajvValidate(cleanInput));
      const zodOk = ValidateReleaseContractObject(cleanInput).Success;
      const scriptOk = ciModule.validateReleaseContract(cleanInput).length === 0;

      expect(ajvOk, `Ajv mismatch on "${tc.Name}": ${JSON.stringify(ajvValidate.errors)}`).toBe(tc.ExpectedValid);
      expect(zodOk, `Zod mismatch on "${tc.Name}"`).toBe(tc.ExpectedValid);
      expect(scriptOk, `CI script mismatch on "${tc.Name}"`).toBe(tc.ExpectedValid);
    }
  });
});
