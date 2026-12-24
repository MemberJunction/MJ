import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    WORLD_MANIFEST_SCHEMA_VERSION,
    IsValidRfc4122Uuid,
    ValidateWorldManifest,
    ComposeWorldManifests,
    ResolveWorldVariables,
    WorldVariableError,
    type WorldManifest,
} from '../world-manifest';
import { LoadWorldManifestFile, WriteWorldManifestFile } from '../world-manifest/io';

const ID_ADMIN = '11111111-1111-4111-8111-111111111111';
const ID_VIEWER = '22222222-2222-4222-8222-222222222222';
const ID_QUERY = '33333333-3333-4333-8333-333333333333';
const ID_PERSON = '44444444-4444-4444-8444-444444444444';
const CORE_GIT_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const COMMON_GIT_SHA = 'DEADBEEF0123456789ABCDEF0123456789ABCDEF';

function makeCoreManifest(overrides?: Partial<WorldManifest>): WorldManifest {
    return {
        SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
        Layer: {
            AppSlug: 'core-mj',
            Version: '6.3.0-edge.7',
            GitSha: CORE_GIT_SHA,
            HasNewCommitsSincePriorEdge: true,
            DependsOn: [],
        },
        Identities: {
            admin: {
                UserId: ID_ADMIN,
                Email: 'admin@world.test',
                AppSlug: 'core-mj',
                RoleNames: ['Developer'],
            },
            viewer: {
                UserId: ID_VIEWER,
                Email: 'viewer@world.test',
                AppSlug: 'core-mj',
                RoleNames: ['UI'],
            },
        },
        Records: {
            'world.mj.queries.revenueByRegion': {
                Entity: 'MJ: Queries',
                Id: ID_QUERY,
                AppSlug: 'core-mj',
                KeyFields: { Name: 'Revenue By Region' },
            },
        },
        SecurityExpectations: [
            { Identity: 'viewer', Entity: 'MJ: API Keys', Operation: 'read', Expect: 'deny' },
        ],
        UiCoverageMap: [
            { AppName: 'Data Explorer', DashboardOrResource: 'Queries', RequiredTestIds: ['T010'] },
        ],
        GeneratedAt: '2026-12-22T12:00:00.000Z',
        ...overrides,
    };
}

function makeCommonManifest(overrides?: Partial<WorldManifest>): WorldManifest {
    return {
        SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
        Layer: {
            AppSlug: 'bizapps-common',
            Version: '1.2.0-edge.1',
            GitSha: COMMON_GIT_SHA,
            HasNewCommitsSincePriorEdge: false,
            DependsOn: ['core-mj'],
        },
        Identities: {
            // Same UUID in uppercase to verify case-insensitive UUIDsEqual matching across SQL Server / PG
            admin: {
                UserId: ID_ADMIN.toUpperCase(),
                Email: 'admin@world.test',
                AppSlug: 'bizapps-common',
            },
        },
        Records: {
            'world.common.people.alice': {
                Entity: 'Common: People',
                Id: ID_PERSON,
                AppSlug: 'bizapps-common',
                KeyFields: { Email: 'alice@northstar.test' },
            },
        },
        SecurityExpectations: [
            { Identity: 'viewer', Entity: 'Common: People', Operation: 'read', Expect: 'allow' },
        ],
        UiCoverageMap: [
            { AppName: 'Data Explorer', DashboardOrResource: 'Queries', RequiredTestIds: ['T012', 'T010'] },
            { AppName: 'Common', RequiredTestIds: ['C001'] },
        ],
        GeneratedAt: '2026-12-22T13:00:00.000Z',
        ...overrides,
    };
}

describe('WorldManifest schema, composition, variable resolution, and IO', () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop()!;
            await rm(dir, { recursive: true, force: true });
        }
    });

    describe('ValidateWorldManifest', () => {
        it('accepts a valid v1 manifest', () => {
            const manifest = makeCoreManifest();
            const result = ValidateWorldManifest(manifest);
            expect(result.Valid).toBe(true);
            expect(result.Errors).toEqual([]);
            expect(result.Manifest?.Layer.AppSlug).toBe('core-mj');
        });

        it('rejects non-objects, wrong schema version, invalid UUIDs, and bad timestamps', () => {
            expect(ValidateWorldManifest(null).Valid).toBe(false);
            const invalid = {
                ...makeCoreManifest(),
                SchemaVersion: 2,
                Identities: {
                    bad: { UserId: 'not-a-uuid', Email: '', AppSlug: 'core-mj' },
                },
                SecurityExpectations: [
                    { Identity: 'bad', Entity: 'MJ: Users', Operation: 'drop-table', Expect: 'maybe' },
                ],
                GeneratedAt: 'not-a-date',
            };
            const result = ValidateWorldManifest(invalid);
            expect(result.Valid).toBe(false);
            expect(result.Errors.some(e => e.includes('SchemaVersion'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Identities.bad.UserId'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Identities.bad.Email'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Operation'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Expect'))).toBe(true);
            expect(result.Errors.some(e => e.includes('GeneratedAt'))).toBe(true);
        });

        it('enforces strict non-nil RFC-4122 UUIDs on identities and canonical (non-scratch) records', () => {
            const validUuids = [
                '11111111-1111-1111-8111-111111111111', // v1
                '22222222-2222-4222-9222-222222222222', // v4
                '33333333-3333-5333-a333-333333333333', // v5
                '44444444-4444-4444-B444-444444444444', // uppercase v4
            ];
            for (const uuid of validUuids) {
                expect(IsValidRfc4122Uuid(uuid)).toBe(true);
            }

            const invalidUuids = [
                '',
                '   ',
                'NEWID()',
                'newid()',
                'not-a-uuid',
                '00000000-0000-0000-0000-000000000000', // nil UUID
                '10000000-0000-0000-0000-000000000001', // zero-version placeholder
                '11111111-1111-4111-0111-111111111111', // invalid variant nibble
                ` ${ID_ADMIN} `, // surrounding whitespace
                null,
                undefined,
            ];
            for (const bad of invalidUuids) {
                expect(IsValidRfc4122Uuid(bad)).toBe(false);
            }

            const manifest = makeCoreManifest({
                Identities: {
                    nilUser: { UserId: '00000000-0000-0000-0000-000000000000', Email: 'nil@world.test', AppSlug: 'core-mj' },
                    dynUser: { UserId: 'NEWID()', Email: 'dyn@world.test', AppSlug: 'core-mj' },
                    missingUser: { UserId: '', Email: 'miss@world.test', AppSlug: 'core-mj' },
                },
                Records: {
                    'world.mj.queries.nil': { Entity: 'MJ: Queries', Id: '00000000-0000-0000-0000-000000000000', AppSlug: 'core-mj' },
                    'world.mj.queries.newid': { Entity: 'MJ: Queries', Id: 'NEWID()', AppSlug: 'core-mj' },
                    'world.mj.queries.missing': { Entity: 'MJ: Queries', Id: '', AppSlug: 'core-mj' },
                    'world.mj.queries.placeholder': { Entity: 'MJ: Queries', Id: '10000000-0000-0000-0000-000000000001', AppSlug: 'core-mj' },
                    'world.mj.queries.scratch': { Entity: 'MJ: Queries', Id: 'temp-scratch-1', AppSlug: 'core-mj', Scratch: true },
                },
            });
            const result = ValidateWorldManifest(manifest);
            expect(result.Valid).toBe(false);
            expect(result.Errors.some(e => e.includes('Identities.nilUser.UserId'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Identities.dynUser.UserId'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Identities.missingUser.UserId'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Records.world.mj.queries.nil.Id'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Records.world.mj.queries.newid.Id'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Records.world.mj.queries.missing.Id'))).toBe(true);
            expect(result.Errors.some(e => e.includes('Records.world.mj.queries.placeholder.Id'))).toBe(true);
            // Scratch records allow non-UUID disposable IDs
            expect(result.Errors.some(e => e.includes('Records.world.mj.queries.scratch'))).toBe(false);
        });

        it('rejects duplicate UUIDs across distinct non-alias records of the same entity and validates AliasOf', () => {
            const dupManifest = makeCoreManifest({
                Records: {
                    'world.mj.queries.one': { Entity: 'MJ: Queries', Id: ID_QUERY, AppSlug: 'core-mj' },
                    'world.mj.queries.two': { Entity: 'MJ: Queries', Id: ID_QUERY.toUpperCase(), AppSlug: 'core-mj' },
                    'world.mj.dashboards.okSameUuidDiffEntity': { Entity: 'MJ: Dashboards', Id: ID_QUERY, AppSlug: 'core-mj' },
                },
            });
            const dupResult = ValidateWorldManifest(dupManifest);
            expect(dupResult.Valid).toBe(false);
            expect(dupResult.Errors).toHaveLength(1);
            expect(dupResult.Errors[0]).toMatch(/Duplicate UUID.*MJ: Queries.*world\.mj\.queries\.one.*world\.mj\.queries\.two/i);

            const validAliasManifest = makeCoreManifest({
                Records: {
                    'world.mj.queries.primary': { Entity: 'MJ: Queries', Id: ID_QUERY, AppSlug: 'core-mj' },
                    'world.mj.queries.alias': {
                        Entity: 'MJ: Queries',
                        Id: ID_QUERY.toUpperCase(),
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.primary',
                    },
                },
            });
            expect(ValidateWorldManifest(validAliasManifest).Valid).toBe(true);

            const badAliasManifest = makeCoreManifest({
                Records: {
                    'world.mj.queries.primary': { Entity: 'MJ: Queries', Id: ID_QUERY, AppSlug: 'core-mj' },
                    'world.mj.queries.self': {
                        Entity: 'MJ: Queries',
                        Id: ID_PERSON,
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.self',
                    },
                    'world.mj.queries.dangling': {
                        Entity: 'MJ: Queries',
                        Id: '66666666-6666-4666-8666-666666666666',
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.nonexistent',
                    },
                    'world.mj.queries.mismatch': {
                        Entity: 'MJ: Queries',
                        Id: '77777777-7777-4777-8777-777777777777',
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.primary',
                    },
                },
            });
            const badAliasResult = ValidateWorldManifest(badAliasManifest);
            expect(badAliasResult.Valid).toBe(false);
            expect(badAliasResult.Errors.some(e => e.includes('cannot reference itself'))).toBe(true);
            expect(badAliasResult.Errors.some(e => e.includes('missing record'))).toBe(true);
            expect(badAliasResult.Errors.some(e => e.includes('does not match entity/ID'))).toBe(true);

            // F-11: Reject mutual AliasOf cycles, alias chains, and AliasOf targeting Scratch records
            const aliasCycleAndScratchManifest = makeCoreManifest({
                Records: {
                    'world.mj.queries.canonical': {
                        Entity: 'MJ: Queries',
                        Id: ID_QUERY,
                        AppSlug: 'core-mj',
                    },
                    'world.mj.queries.chainMid': {
                        Entity: 'MJ: Queries',
                        Id: ID_QUERY,
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.canonical',
                    },
                    'world.mj.queries.chainLeaf': {
                        Entity: 'MJ: Queries',
                        Id: ID_QUERY,
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.chainMid',
                    },
                    'world.mj.queries.cycleA': {
                        Entity: 'MJ: Queries',
                        Id: '88888888-8888-4888-8888-888888888888',
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.cycleB',
                    },
                    'world.mj.queries.cycleB': {
                        Entity: 'MJ: Queries',
                        Id: '88888888-8888-4888-8888-888888888888',
                        AppSlug: 'core-mj',
                        AliasOf: 'world.mj.queries.cycleA',
                    },
                    'world.mj.queries.scratchTarget': {
                        Entity: 'MJ: Queries',
                        Id: 'scratch-id-1',
                        AppSlug: 'core-mj',
                        Scratch: true,
                    },
                    'world.mj.queries.aliasToScratch': {
                        Entity: 'MJ: Queries',
                        Id: 'scratch-id-1',
                        AppSlug: 'core-mj',
                        Scratch: true,
                        AliasOf: 'world.mj.queries.scratchTarget',
                    },
                },
            });
            const cycleResult = ValidateWorldManifest(aliasCycleAndScratchManifest);
            expect(cycleResult.Valid).toBe(false);
            expect(cycleResult.Errors.some(e => e.includes('world.mj.queries.chainLeaf.AliasOf') && e.includes('cannot itself declare AliasOf'))).toBe(true);
            expect(cycleResult.Errors.some(e => e.includes('world.mj.queries.cycleA.AliasOf') && e.includes('cannot itself declare AliasOf'))).toBe(true);
            expect(cycleResult.Errors.some(e => e.includes('world.mj.queries.cycleB.AliasOf') && e.includes('cannot itself declare AliasOf'))).toBe(true);
            expect(cycleResult.Errors.some(e => e.includes('world.mj.queries.aliasToScratch.AliasOf') && e.includes('cannot reference a Scratch record'))).toBe(true);
        });

        it('rejects non-40-hex GitSha values and accepts lowercase and uppercase 40-hex SHAs', () => {
            expect(ValidateWorldManifest(makeCoreManifest()).Valid).toBe(true);
            expect(ValidateWorldManifest(makeCommonManifest()).Valid).toBe(true);

            const invalidShas = [
                '',
                'abc',
                'abc1234',
                'HEAD',
                'a'.repeat(39),
                'a'.repeat(41),
                'g'.repeat(40),
                ` ${CORE_GIT_SHA}`,
                `${CORE_GIT_SHA} `,
            ];
            for (const badSha of invalidShas) {
                const candidate = makeCoreManifest();
                candidate.Layer.GitSha = badSha;
                const result = ValidateWorldManifest(candidate);
                expect(result.Valid, `Expected GitSha '${badSha}' to be rejected`).toBe(false);
                expect(result.Errors.some(e => e.includes('Layer.GitSha'))).toBe(true);
            }
        });

        it('rejects non-canonical AppSlug values across Layer, DependsOn, Identities, and Records', () => {
            const invalidSlugs = [
                '',
                'Core-MJ',
                'core_mj',
                'core mj',
                'core/mj',
                '-core-mj',
                'core-mj-',
                'core--mj',
                ' core-mj',
            ];
            for (const badSlug of invalidSlugs) {
                const badLayer = makeCoreManifest();
                badLayer.Layer.AppSlug = badSlug;
                const layerResult = ValidateWorldManifest(badLayer);
                expect(layerResult.Valid, `Expected Layer.AppSlug '${badSlug}' to be rejected`).toBe(false);
                expect(layerResult.Errors.some(e => e.includes('Layer.AppSlug'))).toBe(true);

                const badDep = makeCoreManifest();
                badDep.Layer.DependsOn = [badSlug];
                const depResult = ValidateWorldManifest(badDep);
                expect(depResult.Valid, `Expected Layer.DependsOn '${badSlug}' to be rejected`).toBe(false);
                expect(depResult.Errors.some(e => e.includes('Layer.DependsOn'))).toBe(true);

                const badIdentity = makeCoreManifest();
                badIdentity.Identities.admin.AppSlug = badSlug;
                const idResult = ValidateWorldManifest(badIdentity);
                expect(idResult.Valid, `Expected Identities.admin.AppSlug '${badSlug}' to be rejected`).toBe(false);
                expect(idResult.Errors.some(e => e.includes('Identities.admin.AppSlug'))).toBe(true);

                const badRecord = makeCoreManifest();
                badRecord.Records['world.mj.queries.revenueByRegion'].AppSlug = badSlug;
                const recResult = ValidateWorldManifest(badRecord);
                expect(recResult.Valid, `Expected Records AppSlug '${badSlug}' to be rejected`).toBe(false);
                expect(recResult.Errors.some(e => e.includes('Records.world.mj.queries.revenueByRegion.AppSlug'))).toBe(true);
            }
        });
    });

    describe('ComposeWorldManifests', () => {
        it('merges manifests additively in topological DAG order without mutating inputs', () => {
            const core = makeCoreManifest();
            const common = makeCommonManifest();
            const coreSnapshot = JSON.stringify(core);
            const commonSnapshot = JSON.stringify(common);

            // Supply in reverse order to verify topological sorting
            const composed = ComposeWorldManifests([common, core]);

            expect(composed.Layers?.map(l => l.AppSlug)).toEqual(['core-mj', 'bizapps-common']);
            expect(composed.Layer.AppSlug).toBe('bizapps-common');
            expect(Object.keys(composed.Records)).toEqual([
                'world.common.people.alice',
                'world.mj.queries.revenueByRegion',
            ]);
            expect(composed.SecurityExpectations).toHaveLength(2);
            expect(composed.UiCoverageMap.find(u => u.DashboardOrResource === 'Queries')?.RequiredTestIds).toEqual(['T010', 'T012']);
            expect(composed.GeneratedAt).toBe('2026-12-22T13:00:00.000Z');
            expect(JSON.stringify(core)).toBe(coreSnapshot);
            expect(JSON.stringify(common)).toBe(commonSnapshot);
        });

        it('rejects duplicate layer conflicts unless OverwriteLayers is true', () => {
            const a = makeCoreManifest();
            const b = makeCoreManifest({ GeneratedAt: '2026-12-22T14:00:00.000Z' });
            expect(() => ComposeWorldManifests([a, b])).toThrow(/Duplicate WorldManifest layer conflict/);
            const overwritten = ComposeWorldManifests([a, b], { OverwriteLayers: true });
            expect(overwritten.GeneratedAt).toBe('2026-12-22T14:00:00.000Z');
        });

        it('rejects identity UUID mismatches across layers', () => {
            const core = makeCoreManifest();
            const mismatched = makeCommonManifest({
                Identities: {
                    admin: {
                        UserId: '99999999-9999-4999-8999-999999999999',
                        Email: 'admin@world.test',
                        AppSlug: 'bizapps-common',
                    },
                },
            });
            expect(() => ComposeWorldManifests([core, mismatched])).toThrow(/Identity UUID mismatch for 'admin'/);
        });

        it('rejects conflicting upstream records unless OverwriteLayers is true', () => {
            const core = makeCoreManifest();
            const conflict = makeCommonManifest({
                Records: {
                    'world.mj.queries.revenueByRegion': {
                        Entity: 'MJ: Queries',
                        Id: '55555555-5555-4555-8555-555555555555',
                        AppSlug: 'bizapps-common',
                    },
                },
            });
            expect(() => ComposeWorldManifests([core, conflict])).toThrow(/Record conflict/);
            const replaced = ComposeWorldManifests([core, conflict], { OverwriteLayers: true });
            expect(replaced.Records['world.mj.queries.revenueByRegion'].Id).toBe('55555555-5555-4555-8555-555555555555');
        });

        it('rejects empty input array', () => {
            expect(() => ComposeWorldManifests([])).toThrow(/at least one manifest/);
        });

        it('rejects cross-layer duplicate UUID conflicts for the same entity (case-insensitive)', () => {
            const core = makeCoreManifest();
            const dupAcrossLayer = makeCommonManifest({
                Records: {
                    'world.common.queries.stolenCoreUuid': {
                        Entity: 'MJ: Queries',
                        Id: ID_QUERY.toUpperCase(),
                        AppSlug: 'bizapps-common',
                    },
                },
            });
            expect(() => ComposeWorldManifests([core, dupAcrossLayer])).toThrow(
                /Cross-layer UUID conflict for entity 'MJ: Queries'/
            );

            // Different entity sharing the same UUID across layers is permitted
            const differentEntity = makeCommonManifest({
                Records: {
                    'world.common.people.sameUuidOtherEntity': {
                        Entity: 'Common: People',
                        Id: ID_QUERY.toUpperCase(),
                        AppSlug: 'bizapps-common',
                    },
                },
            });
            expect(() => ComposeWorldManifests([core, differentEntity])).not.toThrow();
        });
    });

    describe('ResolveWorldVariables', () => {
        it('resolves identities, dotted records, nested KeyFields, and layer metadata', () => {
            const composed = ComposeWorldManifests([makeCoreManifest(), makeCommonManifest()]);
            const template = [
                'user={{world.identities.admin}}',
                'email={{world.identities.viewer.email}}',
                'query={{world.records.world.mj.queries.revenueByRegion}}',
                'queryShort={{world.records.mj.queries.revenueByRegion}}',
                'person={{world.records.common.people.alice.KeyFields.Email}}',
                'layer={{world.layer.appSlug}}',
            ].join(' ');
            const resolved = ResolveWorldVariables(template, composed);
            expect(resolved).toBe(
                `user=${ID_ADMIN} email=viewer@world.test query=${ID_QUERY} queryShort=${ID_QUERY} person=alice@northstar.test layer=bizapps-common`
            );
        });

        it('throws WorldVariableError on missing key in strict mode and preserves token when non-strict', () => {
            const manifest = makeCoreManifest();
            expect(() => ResolveWorldVariables('{{world.records.does.not.exist}}', manifest)).toThrow(WorldVariableError);
            expect(ResolveWorldVariables('{{world.records.does.not.exist}}', manifest, { Strict: false })).toBe(
                '{{world.records.does.not.exist}}'
            );
        });
    });

    describe('LoadWorldManifestFile / WriteWorldManifestFile', () => {
        it('round-trips a valid manifest through disk and rejects invalid JSON/schema', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-manifest-'));
            tempDirs.push(dir);
            const filePath = join(dir, 'nested', 'world-manifest.json');
            const composed = ComposeWorldManifests([makeCoreManifest(), makeCommonManifest()]);

            await WriteWorldManifestFile(filePath, composed);
            const loaded = await LoadWorldManifestFile(filePath);
            expect(loaded).toEqual(composed);

            await expect(
                WriteWorldManifestFile(join(dir, 'bad.json'), { ...composed, SchemaVersion: 99 as unknown as 1 })
            ).rejects.toThrow(/Refusing to write invalid WorldManifest/);
        });
    });
});
