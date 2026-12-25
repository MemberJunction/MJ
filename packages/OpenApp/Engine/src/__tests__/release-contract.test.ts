import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    IsSafeRelativeContractPath,
    LoadReleaseContractFromFile,
    ParseAndValidateReleaseContract,
    RELEASE_CONTRACT_FILE_NAME,
    RELEASE_CONTRACT_SCHEMA_VERSION,
    ResolveRepoReleaseContract,
    ValidateReleaseContractObject,
} from '../release/release-contract.js';
import { ValidateManifestObject } from '../manifest/manifest-loader.js';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');

function makeThirdPartyOpenAppContract(): Record<string, unknown> {
    return {
        schemaVersion: '1.0',
        repoType: 'open-app',
        appName: 'acme-inventory',
        schema: 'acme_inventory',
        topoDependencies: ['core-mj', 'acme-shared-kernel'],
        metadataSync: {
            enabled: true,
            includedDirs: ['metadata'],
            excludedOptionalDirs: ['metadata-optional/demo-seed'],
            holdbackUnreleasedGlob: 'migrations/V*__Metadata_Sync*.sql',
            tagPattern: 'v*',
            migrationsDir: 'migrations',
            pgMigrationsDir: 'migrations-pg',
            pgConvert: true,
            splitMaxLines: 10000,
            verifyCodeGenNoDrift: true,
        },
        certification: {
            enabled: true,
            worldManifestPath: 'world-manifest.acme-inventory.json',
            testSuites: {
                deterministic: 'acme-inventory-integration',
                liveModel: 'acme-inventory-live',
                uiRegression: 'acme-inventory-ui',
                mjBench: false,
            },
            estateCertifyConfig: 'ci/estate-certify.json',
        },
        publish: {
            strategy: 'changesets-npm',
            dryRunOnly: true,
            credentialRef: 'ACME_NPM_TOKEN_REF',
            hitlPolicy: {
                edge: 'github-issue',
                lts: 'github-issue',
            },
        },
        backport: {
            enabled: true,
            ltsBranches: ['lts/1'],
            labels: ['backport/lts-1'],
            autoProposeCategories: ['security', 'data-loss'],
        },
        runbookPath: 'docs/RELEASE_RUNBOOK.md',
    };
}

describe('Release Contract (mj-release.json / mj-app.json release block)', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = mkdtempSync(path.join(os.tmpdir(), 'mj-release-contract-test-'));
    });

    afterEach(() => {
        rmSync(tempDir, { recursive: true, force: true });
    });

    describe('Core MJ root mj-release.json & JSON Schema', () => {
        it('validates the committed Core MJ mj-release.json at repository root', () => {
            const rootContractPath = path.join(REPO_ROOT, RELEASE_CONTRACT_FILE_NAME);
            expect(existsSync(rootContractPath)).toBe(true);

            const result = LoadReleaseContractFromFile(rootContractPath);
            expect(result.Success, (result.Errors ?? []).join('\n')).toBe(true);
            expect(result.SourceKind).toBe('mj-release.json');
            expect(result.Contract?.schemaVersion).toBe(RELEASE_CONTRACT_SCHEMA_VERSION);
            expect(result.Contract?.repoType).toBe('core');
            expect(result.Contract?.appName).toBe('core-mj');
            expect(result.Contract?.schema).toBe('__mj');
            expect(result.Contract?.metadataSync.versionSource).toBe('packages/MJCore/package.json');
            expect(result.Contract?.publish.dryRunOnly).toBe(true);
            expect(result.Contract?.publish.hitlPolicy.lts).toBe('github-issue');
        });

        it('ships a valid JSON Schema file at schemas/mj-release.schema.json with $defs.embeddedRelease and gitTagPattern', () => {
            const schemaPath = path.join(REPO_ROOT, 'schemas', 'mj-release.schema.json');
            expect(existsSync(schemaPath)).toBe(true);

            const schemaDoc = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
                $schema: string;
                required: string[];
                additionalProperties: boolean;
                $defs: Record<string, unknown>;
            };

            expect(schemaDoc.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
            expect(schemaDoc.additionalProperties).toBe(false);
            expect(schemaDoc.$defs['safeRelativePath']).toBeDefined();
            expect(schemaDoc.$defs['gitTagPattern']).toBeDefined();
            expect(schemaDoc.$defs['embeddedRelease']).toBeDefined();
            expect(schemaDoc.$defs['repoSlug']).toBeDefined();
            expect(schemaDoc.$defs['sqlSchemaName']).toBeDefined();
        });
    });

    describe('Third-party Open Apps & BizApps (zero MJ-org hardcoding)', () => {
        it('accepts an external third-party Open App contract with custom schema, tagPattern, and canonical slug topoDependencies', () => {
            const contract = makeThirdPartyOpenAppContract();
            (contract['metadataSync'] as Record<string, unknown>)['tagPattern'] = '@acme/pkg@*';
            const result = ValidateReleaseContractObject(contract);
            expect(result.Success, (result.Errors ?? []).join('\n')).toBe(true);
            expect(result.Contract?.appName).toBe('acme-inventory');
            expect(result.Contract?.schema).toBe('acme_inventory');
            expect(result.Contract?.metadataSync.tagPattern).toBe('@acme/pkg@*');
            expect(result.Contract?.publish.dryRunOnly).toBe(true);
        });

        it('defaults publish.dryRunOnly to true when omitted', () => {
            const contract = makeThirdPartyOpenAppContract();
            const publish = contract['publish'] as Record<string, unknown>;
            delete publish['dryRunOnly'];

            const result = ValidateReleaseContractObject(contract);
            expect(result.Success, (result.Errors ?? []).join('\n')).toBe(true);
            expect(result.Contract?.publish.dryRunOnly).toBe(true);
        });

        it('accepts a tool repository with metadataSync disabled and empty includedDirs', () => {
            const toolContract = {
                schemaVersion: '1.0',
                repoType: 'tool',
                appName: 'acme-cli-helper',
                topoDependencies: [],
                metadataSync: {
                    enabled: false,
                    includedDirs: [],
                    migrationsDir: 'migrations',
                },
                certification: { enabled: false },
                publish: {
                    strategy: 'none',
                    hitlPolicy: { edge: 'pr-approval', lts: 'github-issue' },
                },
                backport: { enabled: false, ltsBranches: [] },
            };

            const result = ValidateReleaseContractObject(toolContract);
            expect(result.Success, (result.Errors ?? []).join('\n')).toBe(true);
            expect(result.Contract?.repoType).toBe('tool');
            expect(result.Contract?.publish.dryRunOnly).toBe(true);
        });
    });

    describe('ResolveRepoReleaseContract & MjAppManifestSchema install-time resilience (M5, M6, L6, L11)', () => {
        it('resolves embedded "release" block in mj-app.json, inheriting appName, schema, repoType, and defaulting topoDependencies to []', () => {
            const embedded = makeThirdPartyOpenAppContract();
            delete embedded['appName'];
            delete embedded['schema'];
            delete embedded['repoType'];
            delete embedded['topoDependencies'];

            const appManifest = {
                manifestVersion: 1,
                name: 'acme-inventory',
                displayName: 'Acme Inventory',
                description: 'Third-party inventory management app for MemberJunction.',
                version: '1.2.0',
                publisher: { name: 'Acme Corp', email: 'eng@acme.example' },
                repository: 'https://github.com/acme/mj-inventory',
                mjVersionRange: '>=6.3.0-edge.1 <7.0.0',
                schema: { name: 'acme_inventory', createIfNotExists: true },
                migrations: { directory: 'migrations', engine: 'skyway' },
                dependencies: { 'acme-common': '^1.0.0' },
                release: embedded,
            };

            const manifestValidation = ValidateManifestObject(appManifest);
            expect(manifestValidation.Success, (manifestValidation.Errors ?? []).join('\n')).toBe(true);
            expect(manifestValidation.Manifest?.release).toBeDefined();

            writeFileSync(path.join(tempDir, 'mj-app.json'), JSON.stringify(appManifest, null, 2));
            const resolved = ResolveRepoReleaseContract(tempDir);
            expect(resolved.Success, (resolved.Errors ?? []).join('\n')).toBe(true);
            expect(resolved.SourceKind).toBe('mj-app.json');
            expect(resolved.Contract?.repoType).toBe('open-app');
            expect(resolved.Contract?.appName).toBe('acme-inventory');
            expect(resolved.Contract?.schema).toBe('acme_inventory');
            // L6: matches CI script default [] rather than silently copying manifest dependencies
            expect(resolved.Contract?.topoDependencies).toEqual([]);
        });

        it('M6: mj app install manifest validation stays forward-compatible with future release schemaVersion', () => {
            const futureManifest = {
                manifestVersion: 1,
                name: 'acme-inventory',
                displayName: 'Acme Inventory',
                description: 'Third-party inventory management app for MemberJunction.',
                version: '2.0.0',
                publisher: { name: 'Acme Corp' },
                repository: 'https://github.com/acme/mj-inventory',
                mjVersionRange: '>=6.3.0-edge.1 <7.0.0',
                schema: { name: 'acme_inventory', createIfNotExists: true },
                release: { schemaVersion: '2.0', futureField: true },
            };
            expect(ValidateManifestObject(futureManifest).Success).toBe(true);
            writeFileSync(path.join(tempDir, 'mj-app.json'), JSON.stringify(futureManifest, null, 2));
            expect(ResolveRepoReleaseContract(tempDir).Success).toBe(false);
        });

        it('rejects embedded "release" block whose appName or schema conflicts with mj-app.json', () => {
            const embedded = makeThirdPartyOpenAppContract();
            embedded['appName'] = 'different-name';
            embedded['schema'] = 'different_schema';

            const appManifest = {
                manifestVersion: 1,
                name: 'acme-inventory',
                schema: { name: 'acme_inventory' },
                release: embedded,
            };

            writeFileSync(path.join(tempDir, 'mj-app.json'), JSON.stringify(appManifest, null, 2));
            const resolved = ResolveRepoReleaseContract(tempDir);
            expect(resolved.Success).toBe(false);
            expect((resolved.Errors ?? []).join('\n')).toContain('release.appName');
            expect((resolved.Errors ?? []).join('\n')).toContain('release.schema');
        });

        it('M5 & L11: standalone mj-release.json must be self-contained (explicit schema) and match sibling mj-app.json', () => {
            const standaloneMissingSchema = makeThirdPartyOpenAppContract();
            delete standaloneMissingSchema['schema'];
            writeFileSync(path.join(tempDir, 'mj-release.json'), JSON.stringify(standaloneMissingSchema, null, 2));
            writeFileSync(
                path.join(tempDir, 'mj-app.json'),
                JSON.stringify({ name: 'acme-inventory', schema: { name: 'acme_inventory' } }),
            );
            // L11 parity: standalone mj-release.json must satisfy schemas/mj-release.schema.json on its own
            expect(ResolveRepoReleaseContract(tempDir).Success).toBe(false);

            const standaloneMismatched = makeThirdPartyOpenAppContract();
            standaloneMismatched['appName'] = 'wrong-slug';
            standaloneMismatched['schema'] = 'wrong_schema';
            writeFileSync(path.join(tempDir, 'mj-release.json'), JSON.stringify(standaloneMismatched, null, 2));
            const mismatchedRes = ResolveRepoReleaseContract(tempDir);
            expect(mismatchedRes.Success).toBe(false);
            expect((mismatchedRes.Errors ?? []).join('\n')).toContain('mj-release.json.appName');
            expect((mismatchedRes.Errors ?? []).join('\n')).toContain('mj-release.json.schema');

            const standaloneValid = makeThirdPartyOpenAppContract();
            writeFileSync(path.join(tempDir, 'mj-release.json'), JSON.stringify(standaloneValid, null, 2));
            const validRes = ResolveRepoReleaseContract(tempDir);
            expect(validRes.Success, (validRes.Errors ?? []).join('\n')).toBe(true);
            expect(validRes.SourceKind).toBe('mj-release.json');
        });

        it('fails cleanly when neither mj-release.json nor mj-app.json exists', () => {
            const resolved = ResolveRepoReleaseContract(tempDir);
            expect(resolved.Success).toBe(false);
            expect((resolved.Errors ?? []).join('\n')).toContain('Neither mj-release.json nor mj-app.json');
        });
    });

    describe('Negative validation, H2/H3/M9/M-R2-5/L11 enforcement & security boundaries', () => {
        it('H2: rejects open-app with metadataSync.enabled = true when schema is missing or equals __mj', () => {
            const missingSchema = makeThirdPartyOpenAppContract();
            delete missingSchema['schema'];
            expect(ValidateReleaseContractObject(missingSchema).Success).toBe(false);

            const coreSchemaOnOpenApp = makeThirdPartyOpenAppContract();
            coreSchemaOnOpenApp['schema'] = '__mj';
            expect(ValidateReleaseContractObject(coreSchemaOnOpenApp).Success).toBe(false);
        });

        it('H3: rejects SQL schema longer than 63 chars (PostgreSQL portability limit)', () => {
            const longSchema = makeThirdPartyOpenAppContract();
            longSchema['schema'] = 'a'.repeat(64);
            expect(ValidateReleaseContractObject(longSchema).Success).toBe(false);
        });

        it('M-R2-5 & L11: rejects unsafe tagPattern values and embedded newlines in strings/paths', () => {
            const leadingDashTag = makeThirdPartyOpenAppContract();
            (leadingDashTag['metadataSync'] as Record<string, unknown>)['tagPattern'] = '-v*';
            expect(ValidateReleaseContractObject(leadingDashTag).Success).toBe(false);

            const spaceTag = makeThirdPartyOpenAppContract();
            (spaceTag['metadataSync'] as Record<string, unknown>)['tagPattern'] = 'v* --all';
            expect(ValidateReleaseContractObject(spaceTag).Success).toBe(false);

            const newlineCred = makeThirdPartyOpenAppContract();
            (newlineCred['publish'] as Record<string, unknown>)['credentialRef'] = 'LINE1\nLINE2';
            expect(ValidateReleaseContractObject(newlineCred).Success).toBe(false);

            expect(IsSafeRelativeContractPath('migrations\n/v1')).toBe(false);
        });

        it('M9: rejects non-slug topoDependencies (such as npm scoped packages)', () => {
            const badDeps = makeThirdPartyOpenAppContract();
            badDeps['topoDependencies'] = ['@memberjunction/core'];
            expect(ValidateReleaseContractObject(badDeps).Success).toBe(false);
        });

        it('rejects unknown/typo keys, wrong schemaVersion, empty includedDirs, invalid LTS policy, path traversal, and malformed JSON', () => {
            expect(ValidateReleaseContractObject({ ...makeThirdPartyOpenAppContract(), unknownTopKey: true }).Success).toBe(false);
            expect(ValidateReleaseContractObject({ ...makeThirdPartyOpenAppContract(), schemaVersion: '2.0' }).Success).toBe(false);

            const emptyDirs = makeThirdPartyOpenAppContract();
            (emptyDirs['metadataSync'] as Record<string, unknown>)['includedDirs'] = [];
            expect(ValidateReleaseContractObject(emptyDirs).Success).toBe(false);

            const badLts = makeThirdPartyOpenAppContract();
            ((badLts['publish'] as Record<string, unknown>)['hitlPolicy'] as Record<string, unknown>)['lts'] = 'pr-approval';
            expect(ValidateReleaseContractObject(badLts).Success).toBe(false);

            expect(IsSafeRelativeContractPath('../secrets')).toBe(false);
            expect(IsSafeRelativeContractPath('/etc/passwd')).toBe(false);
            expect(IsSafeRelativeContractPath('C:\\Windows')).toBe(false);
            expect(IsSafeRelativeContractPath(' migrations')).toBe(false);
            expect(IsSafeRelativeContractPath('migrations/v6')).toBe(true);

            expect(ParseAndValidateReleaseContract('{ not valid json').Success).toBe(false);
        });
    });
});
