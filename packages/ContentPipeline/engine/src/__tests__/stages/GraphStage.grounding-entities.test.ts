/**
 * Finding 120 (wave 1b review, round 3): why entities are offered to every content reader.
 *
 * `FilterGroundingTargetsReadableByEveryContentReader` keeps every vector-returned entity candidate as a
 * grounding target without checking any role's grant on `MJ: Entities`. The stated reason is that MJ hands the entity catalog
 * to every signed-in principal: `GenericDatabaseProvider.GetDatasetByName` exempts the `MJ_Metadata`
 * dataset from per-user read checks (pinned in GenericDatabaseProvider's `dataset-caller-scope.test.ts`,
 * "MJ_Metadata stays loadable by every authenticated principal"). These tests pin this side of that
 * reasoning: the entity targets do not depend on any grant, are taken from the metadata the provider
 * already holds (no read is made for them), and carry only the catalog fields every principal receives
 * (name, description, base table and base view), so naming one tells a reader nothing new.
 */
import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import {
    FilterGroundingTargetsReadableByEveryContentReader,
    type GroundingCandidateRef,
} from '../../stages/EntityGroundingTargetReader.js';
import { ok } from './graph-stage-test-helpers.js';

const READER_ROLE = 'role-readers';

interface FakeEntity {
    ID: string;
    Name: string;
    Description: string | null;
    BaseTable: string;
    BaseView: string;
    Permissions: Array<{ RoleID: string; CanRead: boolean; IsDeny: boolean }>;
}

const ENTITIES: FakeEntity[] = [
    { ID: 'ent-items', Name: 'MJ: Content Items', Description: null, BaseTable: 'ContentItem', BaseView: 'vwContentItems', Permissions: [{ RoleID: READER_ROLE, CanRead: true, IsDeny: false }] },
    // Every content reader is denied read on the catalog entity itself.
    { ID: 'ent-entities', Name: 'MJ: Entities', Description: 'The entity catalog', BaseTable: 'Entity', BaseView: 'vwEntities', Permissions: [{ RoleID: READER_ROLE, CanRead: true, IsDeny: true }] },
    // No content reader may read this entity's records.
    { ID: 'ent-payroll', Name: 'Payroll Runs', Description: 'Each payroll run', BaseTable: 'PayrollRun', BaseView: 'vwPayrollRuns', Permissions: [{ RoleID: 'role-hr', CanRead: true, IsDeny: false }] },
];

function provider(reads: string[]): IMetadataProvider {
    return {
        Entities: ENTITIES,
        EntityByName: (name: string) => ENTITIES.find((e) => e.Name === name),
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            reads.push(params.EntityName ?? '');
            return ok([]) as RunViewResult;
        },
    } as Pick<IMetadataProvider, 'Entities' | 'EntityByName'> as IMetadataProvider;
}

/** Every entity returned by the grounding vector search, in ranking order. */
const CANDIDATES: GroundingCandidateRef[] = ENTITIES.map((e) => ({ EntityName: 'MJ: Entities', RecordID: e.ID }));

const user = new UserInfo(undefined, { ID: 'user-1', Name: 'Test', Email: 'test@example.com' });

describe('finding 120: entities are safe to offer to every content reader', () => {
    it('keeps every entity candidate whatever the readers may read, including MJ: Entities itself under a Deny row', async () => {
        const reads: string[] = [];
        const targets = await FilterGroundingTargetsReadableByEveryContentReader(CANDIDATES, 'full-canon', user, provider(reads));
        const entityTargets = targets.filter((t) => t.EntityName === 'MJ: Entities');
        expect(entityTargets.map((t) => t.RecordID).sort()).toEqual(['ent-entities', 'ent-items', 'ent-payroll']);
        // Nothing is read to keep them: they come from the metadata every signed-in principal already loaded.
        expect(reads).toEqual([]);
    });

    it('carries only the catalog fields every principal receives: name, description, base table and base view', async () => {
        const targets = await FilterGroundingTargetsReadableByEveryContentReader(CANDIDATES, 'schema-and-queries', user, provider([]));
        const payroll = targets.find((t) => t.RecordID === 'ent-payroll');
        expect(payroll).toEqual({
            EntityName: 'MJ: Entities',
            RecordID: 'ent-payroll',
            Name: 'Payroll Runs',
            Description: 'Each payroll run',
            SynonymsOrKeywords: ['PayrollRun', 'vwPayrollRuns'],
        });
    });

    it('keeps no entity when grounding is off', async () => {
        expect(await FilterGroundingTargetsReadableByEveryContentReader(CANDIDATES, 'none', user, provider([]))).toEqual([]);
    });
});
