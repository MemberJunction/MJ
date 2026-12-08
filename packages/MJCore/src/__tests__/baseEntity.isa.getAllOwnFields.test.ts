/**
 * BaseEntity.GetAll on an IS-A child whose own column shares its name with a VIRTUAL field of its parent.
 *
 * A parent's virtual field (a view-only column, e.g. a status name joined from a lookup) is not routed to the
 * parent (`EntityInfo.ParentEntityFieldNames` excludes virtual fields), so the child owns a column of that name.
 * GetAll must report the child's value for it on both sides; before the fix the parent's stale virtual value
 * overwrote the child's current value, so a Record Change diff of GetAll(true) against GetAll(false) lost the
 * change (an Application's `Status` under Collaboration's Space, whose view carries a virtual `Status`).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { EntityInfo } from '../generic/entityInfo';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { UserInfo } from '../generic/securityInfo';
import {
    MEETING_ENTITY_DATA,
    MEETING_ENTITY_ID,
    MEETING_FIELDS,
    MOCK_ROLE_ID,
    PRODUCT_ENTITY_DATA,
    PRODUCT_ENTITY_ID,
} from './mocks/MockEntityData';

class MJChainEntity extends BaseEntity {
    public WireParent(parent: BaseEntity, names: Set<string>): void {
        (this as unknown as { _parentEntity: BaseEntity | null })._parentEntity = parent;
        (this as unknown as { _parentEntityFieldNames: Set<string> | null })._parentEntityFieldNames = names;
    }
}

/** Meetings with its own, non-virtual `CategoryName` column: the name of a virtual field of Products. */
const MEETING_WITH_OWN_CATEGORY_DATA = {
    ...MEETING_ENTITY_DATA,
    EntityFields: [
        ...MEETING_FIELDS,
        {
            ...MEETING_FIELDS[1],
            ID: 'f-meet-categoryname',
            EntityID: MEETING_ENTITY_ID,
            Name: 'CategoryName',
            Type: 'nvarchar',
            IsVirtual: false,
            Sequence: 4,
        },
    ],
};

let productInfo: EntityInfo;
let meetingInfo: EntityInfo;
const user = new UserInfo(null, {
    ID: 'user-test-001',
    Name: 'Test User',
    Email: 'test@example.com',
    FirstName: 'Test',
    LastName: 'User',
    IsActive: true,
    UserRoles: [{ UserID: 'user-test-001', RoleID: MOCK_ROLE_ID, RoleName: 'Admin' }],
});

beforeAll(() => {
    const entities = [PRODUCT_ENTITY_DATA, MEETING_WITH_OWN_CATEGORY_DATA].map((d) => new EntityInfo(d));
    Metadata.Provider = { Entities: entities, CurrentUser: user } as unknown as ProviderBase;
    productInfo = entities.find((e) => e.ID === PRODUCT_ENTITY_ID)!;
    meetingInfo = entities.find((e) => e.ID === MEETING_ENTITY_ID)!;
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

/** A loaded Product → Meeting chain whose parent holds `parentCategory` in its virtual field and whose child holds `ownCategory`. */
function loadedChain(parentCategory: string, ownCategory: string): { product: MJChainEntity; meeting: MJChainEntity } {
    const product = new MJChainEntity(productInfo);
    const meeting = new MJChainEntity(meetingInfo);
    product.ContextCurrentUser = user;
    meeting.ContextCurrentUser = user;
    product.NewRecord();
    meeting.NewRecord();
    meeting.WireParent(product, meetingInfo.ParentEntityFieldNames);
    product.Set('Name', 'Conference');
    product.Set('CategoryName', parentCategory);
    meeting.Set('CategoryName', ownCategory);
    product.Fields.forEach((f) => f.ResetOldValue());
    meeting.Fields.forEach((f) => f.ResetOldValue());
    return { product, meeting };
}

describe('BaseEntity.GetAll on an IS-A child whose own column shares a parent virtual field name', () => {
    it('the virtual parent field is not routed to the parent', () => {
        expect(meetingInfo.ParentEntityFieldNames.has('CategoryName')).toBe(false);
        expect(meetingInfo.ParentEntityFieldNames.has('Name')).toBe(true);
    });

    it("current values report the child's own value, not the parent's virtual one", () => {
        const { meeting } = loadedChain('Draft', 'Draft');
        meeting.Set('CategoryName', 'Submitted');

        expect(meeting.GetAll(false).CategoryName).toBe('Submitted');
        expect(meeting.GetAll(true).CategoryName).toBe('Draft');
    });

    it('a field the parent owns still comes from the parent', () => {
        const { product, meeting } = loadedChain('Draft', 'Draft');
        product.Set('Name', 'Renamed');

        expect(meeting.GetAll(false).Name).toBe('Renamed');
        expect(meeting.GetAll(true).Name).toBe('Conference');
    });

    it("only-dirty current values carry the child's own change", () => {
        const { meeting } = loadedChain('Draft', 'Draft');
        meeting.Set('CategoryName', 'Submitted');

        expect(meeting.GetAll(false, true).CategoryName).toBe('Submitted');
    });
});
