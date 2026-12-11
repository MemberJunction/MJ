import { describe, expect, it, vi, afterEach } from 'vitest';
import { EntityInfo, EntityRelationshipInfo, EntityFieldInfo } from '../generic/entityInfo';
import { Metadata } from '../generic/metadata';
import type { BaseEntity } from '../generic/baseEntity';

function makeEntityInfo(id: string, name: string, fieldNames: string[]): EntityInfo {
    const fields = fieldNames.map((fName, idx) => new EntityFieldInfo({
        ID: `${id}-f-${idx}`,
        EntityID: id,
        Name: fName,
        Type: 'nvarchar',
        IsPrimaryKey: idx === 0 || fName === '__mj_integration_InstanceCode',
        IsVirtual: false,
    }));
    return {
        ID: id,
        Name: name,
        Fields: fields,
        FieldByName: (n: string) => fields.find(f => f.Name.toLowerCase() === n.toLowerCase()),
        RelatedEntities: [],
    } as unknown as EntityInfo;
}

function makeParentRecord(entityInfo: EntityInfo, values: Record<string, unknown>): BaseEntity {
    return {
        EntityInfo: entityInfo,
        Get: (name: string) => values[name],
        FirstPrimaryKey: { Name: 'id', Value: values['id'], NeedsQuotes: false },
    } as unknown as BaseEntity;
}

describe('EntityInfo.BuildRelationshipViewParams (multi-instance scoping)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('appends __mj_integration_InstanceCode filter when both parent and related entity carry the column', () => {
        const blastEntity = makeEntityInfo('ent-blast', 'Rasa Blasts', ['id', '__mj_integration_InstanceCode', 'name']);
        const actionEntity = makeEntityInfo('ent-action', 'Rasa Blast Actions', ['id', 'blast_id', '__mj_integration_InstanceCode']);

        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            EntityByID: (id: string) => (id === 'ent-action' ? actionEntity : id === 'ent-blast' ? blastEntity : undefined),
            EntityByName: (name: string) => (name === 'Rasa Blast Actions' ? actionEntity : undefined),
        } as unknown as typeof Metadata.Provider);

        const record = makeParentRecord(blastEntity, { id: 144, __mj_integration_InstanceCode: 'bluecypress' });
        const rel = new EntityRelationshipInfo({
            EntityID: 'ent-blast',
            RelatedEntityID: 'ent-action',
            RelatedEntity: 'Rasa Blast Actions',
            RelatedEntityJoinField: 'blast_id',
            EntityKeyField: 'id',
            Type: 'One To Many',
        });

        const params = EntityInfo.BuildRelationshipViewParams(record, rel);
        expect(params.ExtraFilter).toContain("[blast_id] = '144'");
        expect(params.ExtraFilter).toContain("[__mj_integration_InstanceCode] = 'bluecypress'");
    });

    it('does not append __mj_integration_InstanceCode when the related entity lacks the column', () => {
        const blastEntity = makeEntityInfo('ent-blast', 'Rasa Blasts', ['id', '__mj_integration_InstanceCode']);
        const plainEntity = makeEntityInfo('ent-plain', 'Notes', ['ID', 'BlastID']);

        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            EntityByID: (id: string) => (id === 'ent-plain' ? plainEntity : undefined),
            EntityByName: () => undefined,
        } as unknown as typeof Metadata.Provider);

        const record = makeParentRecord(blastEntity, { id: 144, __mj_integration_InstanceCode: 'bluecypress' });
        const rel = new EntityRelationshipInfo({
            EntityID: 'ent-blast',
            RelatedEntityID: 'ent-plain',
            RelatedEntity: 'Notes',
            RelatedEntityJoinField: 'BlastID',
            EntityKeyField: 'id',
            Type: 'One To Many',
        });

        const params = EntityInfo.BuildRelationshipViewParams(record, rel);
        expect(params.ExtraFilter).not.toContain('__mj_integration_InstanceCode');
    });

    it('also scopes BuildRelationshipViewParamsForJoinFields by __mj_integration_InstanceCode', () => {
        const blastEntity = makeEntityInfo('ent-blast', 'Rasa Blasts', ['id', '__mj_integration_InstanceCode']);
        const childEntity = makeEntityInfo('ent-child', 'Rasa Events', ['id', 'primary_blast_id', 'secondary_blast_id', '__mj_integration_InstanceCode']);

        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            EntityByID: () => undefined,
            EntityByName: (name: string) => (name === 'Rasa Events' ? childEntity : undefined),
        } as unknown as typeof Metadata.Provider);

        const record = makeParentRecord(blastEntity, { id: 144, __mj_integration_InstanceCode: 'pushingsend' });
        const params = EntityInfo.BuildRelationshipViewParamsForJoinFields(
            record,
            'Rasa Events',
            ['primary_blast_id', 'secondary_blast_id'],
        );
        expect(params.ExtraFilter).toContain("([primary_blast_id] = 144 OR [secondary_blast_id] = 144)");
        expect(params.ExtraFilter).toContain("[__mj_integration_InstanceCode] = 'pushingsend'");
    });
});
