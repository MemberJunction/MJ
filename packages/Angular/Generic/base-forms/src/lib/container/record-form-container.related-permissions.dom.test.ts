/**
 * @fileoverview Regression tests for GitHub issue #7571 — related-entity hiding in base-forms.
 *
 * When a user's roles lack `CanRead` on a `DisplayInForm` related entity,
 * `MjRecordFormContainerComponent` should include its section key in
 * `contributionHiddenSectionKeys()` so it is omitted from the rail/More menu,
 * hidden in the DOM, and skipped by `BuildFormCountPlan()`.
 */
import { describe, expect, it } from 'vitest';
import type { EntityInfo, EntityRelationshipInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MjRecordFormContainerComponent } from './record-form-container.component';

interface PermissionStubEntity {
    ID: string;
    Name: string;
    GetUserPermisions?: (user: UserInfo) => { CanRead: boolean };
}

function makeContainer(
    relatedEntities: EntityRelationshipInfo[],
    entitiesById: Map<string, PermissionStubEntity>,
    currentUser: Partial<UserInfo> | undefined,
): MjRecordFormContainerComponent {
    const component = Object.create(MjRecordFormContainerComponent.prototype) as MjRecordFormContainerComponent;
    const provider = {
        CurrentUser: currentUser,
        EntityByID: (id: string) => entitiesById.get(id),
        EntityByName: (name: string) =>
            [...entitiesById.values()].find((entity) => entity.Name.toLowerCase() === name.toLowerCase()),
    } as unknown as IMetadataProvider;

    const parentEntity = {
        ID: 'activity-entity-id',
        Name: 'MJ_BizApps_Common: Activities',
        RelatedEntities: relatedEntities,
        ChildEntities: [],
    } as unknown as EntityInfo;

    Object.defineProperty(component, 'EffectiveEntityInfo', {
        get: () => parentEntity,
        configurable: true,
    });
    Object.defineProperty(component, 'ProviderToUse', {
        get: () => provider,
        configurable: true,
    });
    Object.defineProperty(component, 'BakedRelatedSectionKeys', {
        get: () => [],
        configurable: true,
    });
    Object.defineProperty(component, 'EffectiveShowRelatedEntities', {
        get: () => true,
        configurable: true,
    });
    Object.assign(component as object, {
        formContributionRegistrations: () => [],
        railTabSectionKeys: () => new Set<string>(),
    });

    return component;
}

function getContributionHiddenSectionKeys(container: MjRecordFormContainerComponent): Set<string> {
    return (container as unknown as { contributionHiddenSectionKeys(): Set<string> })
        .contributionHiddenSectionKeys();
}

describe('MjRecordFormContainerComponent — unreadable related-entity hiding (#7571)', () => {
    const unreadableRel = {
        ID: 'rel-sync-details',
        RelatedEntityID: 'sync-details-id',
        RelatedEntity: 'MJ_BizApps_Common: Activity Sync Run Details',
        RelatedEntityJoinField: 'ActivityID',
        DisplayInForm: true,
    } as unknown as EntityRelationshipInfo;

    const readableRel = {
        ID: 'rel-notes',
        RelatedEntityID: 'notes-id',
        RelatedEntity: 'Notes',
        RelatedEntityJoinField: 'ActivityID',
        DisplayInForm: true,
    } as unknown as EntityRelationshipInfo;

    const entityMap = new Map<string, PermissionStubEntity>([
        [
            'sync-details-id',
            {
                ID: 'sync-details-id',
                Name: 'MJ_BizApps_Common: Activity Sync Run Details',
                GetUserPermisions: () => ({ CanRead: false }),
            },
        ],
        [
            'notes-id',
            {
                ID: 'notes-id',
                Name: 'Notes',
                GetUserPermisions: () => ({ CanRead: true }),
            },
        ],
    ]);

    it('hides related-entity sections where GetUserPermisions(currentUser).CanRead is false and keeps readable ones', () => {
        const container = makeContainer(
            [unreadableRel, readableRel],
            entityMap,
            { UserRoles: [] } as unknown as Partial<UserInfo>,
        );
        const hidden = getContributionHiddenSectionKeys(container);

        expect(hidden.has('mJBizAppsCommonActivitySyncRunDetails')).toBe(true);
        expect(hidden.has('notes')).toBe(false);
    });

    it('fails open when CurrentUser or UserRoles is unavailable', () => {
        const noUser = makeContainer([unreadableRel, readableRel], entityMap, undefined);
        const partialUser = makeContainer([unreadableRel, readableRel], entityMap, {});

        expect([...getContributionHiddenSectionKeys(noUser)]).toEqual([]);
        expect([...getContributionHiddenSectionKeys(partialUser)]).toEqual([]);
    });

    it('uses join-field suffix when two DisplayInForm relationships target the same unreadable entity', () => {
        const relA = {
            ID: 'rel-bill',
            RelatedEntityID: 'sync-details-id',
            RelatedEntity: 'Orders',
            RelatedEntityJoinField: 'BillToID',
            DisplayInForm: true,
        } as unknown as EntityRelationshipInfo;
        const relB = {
            ID: 'rel-ship',
            RelatedEntityID: 'sync-details-id',
            RelatedEntity: 'Orders',
            RelatedEntityJoinField: 'ShipToID',
            DisplayInForm: true,
        } as unknown as EntityRelationshipInfo;

        const container = makeContainer(
            [relA, relB],
            entityMap,
            { UserRoles: [] } as unknown as Partial<UserInfo>,
        );
        const hidden = [...getContributionHiddenSectionKeys(container)];

        expect(hidden).toHaveLength(2);
        expect(hidden[0]).toMatch(/BillTo/i);
        expect(hidden[1]).toMatch(/ShipTo/i);
    });
});
