import { describe, it, expect } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    MJUserViewEntityServer,
    type SmartFilterTemplateOptions,
} from '../custom/MJUserViewEntityServer.server.js';

const FULL_ROLE = '11111111-1111-1111-1111-111111111111';
const LIMITED_ROLE = '22222222-2222-2222-2222-222222222222';
const NO_MEETINGS_ROLE = '33333333-3333-3333-3333-333333333333';
const ALL_ROLES = [FULL_ROLE, LIMITED_ROLE, NO_MEETINGS_ROLE];

const ALLOW = FieldPermissionAccess.Allow;

const USER_VIEWS_ID = 'A0000001-0000-4000-8000-000000000001';
const PRODUCTS_ID = 'A0000001-0000-4000-8000-000000000002';
const MEETINGS_ID = 'A0000001-0000-4000-8000-000000000003';
const WEBINARS_ID = 'A0000001-0000-4000-8000-000000000004';
const PUBLICATIONS_ID = 'A0000001-0000-4000-8000-000000000005';
const VENUES_ID = 'A0000001-0000-4000-8000-000000000006';
const REGISTRATIONS_ID = 'A0000001-0000-4000-8000-000000000007';
const ATTENDANCE_ID = 'A0000001-0000-4000-8000-000000000008';
const REVIEWS_ID = 'A0000001-0000-4000-8000-000000000009';
const CATALOG_ORDERS_ID = 'A0000001-0000-4000-8000-000000000010';
const CATEGORIES_ID = 'A0000001-0000-4000-8000-000000000011';
const SHARED_A_ID = 'A0000001-0000-4000-8000-000000000012';
const SHARED_B_ID = 'A0000001-0000-4000-8000-000000000013';

function allowRoles(fieldId: string, roles: string[] = ALL_ROLES) {
    return roles.map((roleId, idx) => ({
        ID: `${fieldId}-perm-${idx}`,
        EntityFieldID: fieldId,
        RoleID: roleId,
        ReadAccess: ALLOW,
        UpdateAccess: ALLOW,
        CreateAccess: ALLOW,
    }));
}

function makeUser(roleId: string, email: string): UserInfo {
    return new UserInfo(undefined, {
        ID: `user-${roleId}`,
        Email: email,
        Type: 'User',
        UserRoles: [{ UserID: `user-${roleId}`, RoleID: roleId }],
    });
}

class TestableUserViewServer extends MJUserViewEntityServer {
    public OverrideAlternateBaseView: string | undefined;

    public override get AlternateBaseView(): string | undefined {
        return this.OverrideAlternateBaseView ?? super.AlternateBaseView;
    }

    public BuildTemplateDataForTest(entityInfo: EntityInfo, options?: SmartFilterTemplateOptions) {
        return this.BuildTemplateData(entityInfo, options);
    }

    public BuildRelatedViewsDescriptionForTest(entityInfo: EntityInfo, md: IMetadataProvider, processedViews: string[]) {
        return this.BuildRelatedViewsDescription(entityInfo, md, processedViews);
    }
}

function createHierarchyFixture() {
    const entities: EntityInfo[] = [];
    const provider: Partial<IMetadataProvider> = {
        Entities: entities,
        EntityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo,
        EntityByID: (id: string) => entities.find(e => e.ID.toLowerCase() === id.toLowerCase()) as EntityInfo,
    };
    const md = provider as IMetadataProvider;

    const reg = (init: Record<string, unknown>): EntityInfo => {
        const entity = new EntityInfo(init, md);
        entities.push(entity);
        return entity;
    };

    const userViews = reg({
        ID: USER_VIEWS_ID,
        Name: 'MJ: User Views',
        SchemaName: '__mj',
        BaseView: 'vwUserViews',
        Fields: [
            { ID: 'uv-id', EntityID: USER_VIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: User Views', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'uv-name', EntityID: USER_VIEWS_ID, Sequence: 2, Name: 'Name', Entity: 'MJ: User Views', Type: 'nvarchar' },
        ],
    });

    const categories = reg({
        ID: CATEGORIES_ID,
        Name: 'Categories',
        SchemaName: 'catalog',
        BaseView: 'vwCategories',
        Permissions: ALL_ROLES.map(r => ({ EntityID: CATEGORIES_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'cat-id', EntityID: CATEGORIES_ID, Sequence: 1, Name: 'ID', Entity: 'Categories', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'cat-name', EntityID: CATEGORIES_ID, Sequence: 2, Name: 'CategoryName', Entity: 'Categories', Type: 'nvarchar' },
        ],
    });

    const venues = reg({
        ID: VENUES_ID,
        Name: 'Venues',
        SchemaName: 'events',
        BaseView: 'vwVenues',
        Permissions: ALL_ROLES.map(r => ({ EntityID: VENUES_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'ven-id', EntityID: VENUES_ID, Sequence: 1, Name: 'ID', Entity: 'Venues', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'ven-city', EntityID: VENUES_ID, Sequence: 2, Name: 'City', Entity: 'Venues', Type: 'nvarchar' },
        ],
    });

    const catalogOrders = reg({
        ID: CATALOG_ORDERS_ID,
        Name: 'Catalog Orders',
        SchemaName: 'commerce',
        BaseView: 'vwCatalogOrders',
        Permissions: ALL_ROLES.map(r => ({ EntityID: CATALOG_ORDERS_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'co-id', EntityID: CATALOG_ORDERS_ID, Sequence: 1, Name: 'ID', Entity: 'Catalog Orders', Type: 'uniqueidentifier', IsPrimaryKey: true },
            {
                ID: 'co-prod',
                EntityID: CATALOG_ORDERS_ID,
                Sequence: 2,
                Name: 'ProductID',
                Entity: 'Catalog Orders',
                Type: 'uniqueidentifier',
                RelatedEntityID: PRODUCTS_ID,
                RelatedEntity: 'Products',
                RelatedEntityBaseView: 'vwProducts',
            },
            { ID: 'co-total', EntityID: CATALOG_ORDERS_ID, Sequence: 3, Name: 'OrderTotal', Entity: 'Catalog Orders', Type: 'money' },
        ],
    });

    const registrations = reg({
        ID: REGISTRATIONS_ID,
        Name: 'Registrations',
        SchemaName: 'events',
        BaseView: 'vwRegistrations',
        EnableFieldLevelSecurity: true,
        Permissions: ALL_ROLES.map(r => ({ EntityID: REGISTRATIONS_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'reg-id', EntityID: REGISTRATIONS_ID, Sequence: 1, Name: 'ID', Entity: 'Registrations', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowRoles('reg-id') },
            {
                ID: 'reg-mtg',
                EntityID: REGISTRATIONS_ID,
                Sequence: 2,
                Name: 'MeetingID',
                Entity: 'Registrations',
                Type: 'uniqueidentifier',
                RelatedEntityID: MEETINGS_ID,
                RelatedEntity: 'Meetings',
                RelatedEntityBaseView: 'vwMeetings',
                EntityFieldPermissions: allowRoles('reg-mtg'),
            },
            { ID: 'reg-status', EntityID: REGISTRATIONS_ID, Sequence: 3, Name: 'RegistrationStatus', Entity: 'Registrations', Type: 'nvarchar', EntityFieldPermissions: allowRoles('reg-status') },
            { ID: 'reg-fee', EntityID: REGISTRATIONS_ID, Sequence: 4, Name: 'InternalFee', Entity: 'Registrations', Type: 'money', EntityFieldPermissions: allowRoles('reg-fee', [FULL_ROLE]) },
        ],
    });

    const attendance = reg({
        ID: ATTENDANCE_ID,
        Name: 'Attendance Records',
        SchemaName: 'events',
        BaseView: 'vwAttendanceRecords',
        Permissions: ALL_ROLES.map(r => ({ EntityID: ATTENDANCE_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'att-id', EntityID: ATTENDANCE_ID, Sequence: 1, Name: 'ID', Entity: 'Attendance Records', Type: 'uniqueidentifier', IsPrimaryKey: true },
            {
                ID: 'att-web',
                EntityID: ATTENDANCE_ID,
                Sequence: 2,
                Name: 'WebinarID',
                Entity: 'Attendance Records',
                Type: 'uniqueidentifier',
                RelatedEntityID: WEBINARS_ID,
                RelatedEntity: 'Webinars',
                RelatedEntityBaseView: 'vwWebinars',
            },
            { ID: 'att-mins', EntityID: ATTENDANCE_ID, Sequence: 3, Name: 'MinutesWatched', Entity: 'Attendance Records', Type: 'int' },
        ],
    });

    const reviews = reg({
        ID: REVIEWS_ID,
        Name: 'Reviews',
        SchemaName: 'publishing',
        BaseView: 'vwReviews',
        Permissions: ALL_ROLES.map(r => ({ EntityID: REVIEWS_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'rev-id', EntityID: REVIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'Reviews', Type: 'uniqueidentifier', IsPrimaryKey: true },
            {
                ID: 'rev-pub',
                EntityID: REVIEWS_ID,
                Sequence: 2,
                Name: 'PublicationID',
                Entity: 'Reviews',
                Type: 'uniqueidentifier',
                RelatedEntityID: PUBLICATIONS_ID,
                RelatedEntity: 'Publications',
                RelatedEntityBaseView: 'vwPublications',
            },
            { ID: 'rev-rating', EntityID: REVIEWS_ID, Sequence: 3, Name: 'Rating', Entity: 'Reviews', Type: 'int' },
        ],
    });

    // Two distinct entities in different schemas that happen to share the same bare BaseView name
    const sharedA = reg({
        ID: SHARED_A_ID,
        Name: 'Alpha Metrics',
        SchemaName: 'alpha',
        BaseView: 'vwSharedMetrics',
        Permissions: ALL_ROLES.map(r => ({ EntityID: SHARED_A_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'sa-id', EntityID: SHARED_A_ID, Sequence: 1, Name: 'ID', Entity: 'Alpha Metrics', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'sa-val', EntityID: SHARED_A_ID, Sequence: 2, Name: 'AlphaScore', Entity: 'Alpha Metrics', Type: 'int' },
        ],
    });

    const sharedB = reg({
        ID: SHARED_B_ID,
        Name: 'Beta Metrics',
        SchemaName: 'beta',
        BaseView: 'vwSharedMetrics',
        Permissions: ALL_ROLES.map(r => ({ EntityID: SHARED_B_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'sb-id', EntityID: SHARED_B_ID, Sequence: 1, Name: 'ID', Entity: 'Beta Metrics', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'sb-val', EntityID: SHARED_B_ID, Sequence: 2, Name: 'BetaScore', Entity: 'Beta Metrics', Type: 'int' },
        ],
    });

    // Root IS-A entity: Products
    const products = reg({
        ID: PRODUCTS_ID,
        Name: 'Products',
        SchemaName: 'catalog',
        BaseView: 'vwProducts',
        Permissions: ALL_ROLES.map(r => ({ EntityID: PRODUCTS_ID, RoleID: r, CanRead: true })),
        Fields: [
            { ID: 'p-id', EntityID: PRODUCTS_ID, Sequence: 1, Name: 'ID', Entity: 'Products', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'p-name', EntityID: PRODUCTS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Products', Type: 'nvarchar' },
            { ID: 'p-sku', EntityID: PRODUCTS_ID, Sequence: 3, Name: 'SKU', Entity: 'Products', Type: 'nvarchar' },
            {
                ID: 'p-cat',
                EntityID: PRODUCTS_ID,
                Sequence: 4,
                Name: 'CategoryID',
                Entity: 'Products',
                Type: 'uniqueidentifier',
                RelatedEntityID: CATEGORIES_ID,
                RelatedEntity: 'Categories',
                RelatedEntityBaseView: 'vwCategories',
            },
        ],
        RelatedEntities: [
            { EntityID: PRODUCTS_ID, RelatedEntityID: MEETINGS_ID, RelatedEntity: 'Meetings', RelatedEntityJoinField: 'ID' },
            { EntityID: PRODUCTS_ID, RelatedEntityID: PUBLICATIONS_ID, RelatedEntity: 'Publications', RelatedEntityJoinField: 'ID' },
            { EntityID: PRODUCTS_ID, RelatedEntityID: CATALOG_ORDERS_ID, RelatedEntity: 'Catalog Orders', RelatedEntityJoinField: 'ProductID' },
            { EntityID: PRODUCTS_ID, RelatedEntityID: SHARED_A_ID, RelatedEntity: 'Alpha Metrics', RelatedEntityJoinField: 'ProductID' },
        ],
    });

    // Level-1 IS-A subtype of Products: Meetings
    // Note: includes inherited ProductName & SKU on its view (as MJ IS-A base views do), plus Meeting-specific columns.
    // Deliberately omits parent FK CategoryID to exercise the stale-metadata case (cross-app subtype lacking a newly added parent FK column).
    const meetings = reg({
        ID: MEETINGS_ID,
        ParentID: PRODUCTS_ID,
        Name: 'Meetings',
        SchemaName: 'events',
        BaseView: 'vwMeetings',
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: MEETINGS_ID, RoleID: FULL_ROLE, CanRead: true },
            { EntityID: MEETINGS_ID, RoleID: LIMITED_ROLE, CanRead: true },
            { EntityID: MEETINGS_ID, RoleID: NO_MEETINGS_ROLE, CanRead: false },
        ],
        Fields: [
            {
                ID: 'm-id',
                EntityID: MEETINGS_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'Meetings',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                RelatedEntityID: PRODUCTS_ID,
                RelatedEntity: 'Products',
                RelatedEntityBaseView: 'vwProducts',
                EntityFieldPermissions: allowRoles('m-id'),
            },
            { ID: 'm-pname', EntityID: MEETINGS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Meetings', Type: 'nvarchar', EntityFieldPermissions: allowRoles('m-pname') },
            { ID: 'm-sku', EntityID: MEETINGS_ID, Sequence: 3, Name: 'SKU', Entity: 'Meetings', Type: 'nvarchar', EntityFieldPermissions: allowRoles('m-sku') },
            { ID: 'm-start', EntityID: MEETINGS_ID, Sequence: 4, Name: 'StartDate', Entity: 'Meetings', Type: 'datetimeoffset', EntityFieldPermissions: allowRoles('m-start') },
            {
                ID: 'm-venue',
                EntityID: MEETINGS_ID,
                Sequence: 5,
                Name: 'VenueID',
                Entity: 'Meetings',
                Type: 'uniqueidentifier',
                RelatedEntityID: VENUES_ID,
                RelatedEntity: 'Venues',
                RelatedEntityBaseView: 'vwVenues',
                // FLS-denied to LIMITED_ROLE to verify outgoing FK target gating on subtypes
                EntityFieldPermissions: allowRoles('m-venue', [FULL_ROLE]),
            },
        ],
        RelatedEntities: [
            { EntityID: MEETINGS_ID, RelatedEntityID: REGISTRATIONS_ID, RelatedEntity: 'Registrations', RelatedEntityJoinField: 'MeetingID' },
            { EntityID: MEETINGS_ID, RelatedEntityID: WEBINARS_ID, RelatedEntity: 'Webinars', RelatedEntityJoinField: 'ID' },
            // Also references Catalog Orders (already on Products) to test single-line deduplication,
            // and Beta Metrics (same bare BaseView as Alpha Metrics) to test entity-ID deduplication.
            { EntityID: MEETINGS_ID, RelatedEntityID: CATALOG_ORDERS_ID, RelatedEntity: 'Catalog Orders', RelatedEntityJoinField: 'ProductID' },
            { EntityID: MEETINGS_ID, RelatedEntityID: SHARED_B_ID, RelatedEntity: 'Beta Metrics', RelatedEntityJoinField: 'MeetingID' },
        ],
    });

    // Level-2 IS-A subtype of Meetings (grandchild of Products): Webinars
    // Deliberately omits inherited parent FK columns (VenueID, CategoryID) to exercise the stale-metadata case.
    const webinars = reg({
        ID: WEBINARS_ID,
        ParentID: MEETINGS_ID,
        Name: 'Webinars',
        SchemaName: 'events',
        BaseView: 'vwWebinars',
        Permissions: ALL_ROLES.map(r => ({ EntityID: WEBINARS_ID, RoleID: r, CanRead: true })),
        Fields: [
            {
                ID: 'w-id',
                EntityID: WEBINARS_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'Webinars',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                RelatedEntityID: MEETINGS_ID,
                RelatedEntity: 'Meetings',
                RelatedEntityBaseView: 'vwMeetings',
            },
            { ID: 'w-pname', EntityID: WEBINARS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Webinars', Type: 'nvarchar' },
            { ID: 'w-start', EntityID: WEBINARS_ID, Sequence: 3, Name: 'StartDate', Entity: 'Webinars', Type: 'datetimeoffset' },
            { ID: 'w-url', EntityID: WEBINARS_ID, Sequence: 4, Name: 'StreamUrl', Entity: 'Webinars', Type: 'nvarchar' },
        ],
        RelatedEntities: [
            { EntityID: WEBINARS_ID, RelatedEntityID: ATTENDANCE_ID, RelatedEntity: 'Attendance Records', RelatedEntityJoinField: 'WebinarID' },
        ],
    });

    // Sibling IS-A subtype of Products: Publications
    const publications = reg({
        ID: PUBLICATIONS_ID,
        ParentID: PRODUCTS_ID,
        Name: 'Publications',
        SchemaName: 'publishing',
        BaseView: 'vwPublications',
        Permissions: ALL_ROLES.map(r => ({ EntityID: PUBLICATIONS_ID, RoleID: r, CanRead: true })),
        Fields: [
            {
                ID: 'pub-id',
                EntityID: PUBLICATIONS_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'Publications',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                RelatedEntityID: PRODUCTS_ID,
                RelatedEntity: 'Products',
                RelatedEntityBaseView: 'vwProducts',
            },
            { ID: 'pub-pname', EntityID: PUBLICATIONS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Publications', Type: 'nvarchar' },
            { ID: 'pub-isbn', EntityID: PUBLICATIONS_ID, Sequence: 3, Name: 'ISBN', Entity: 'Publications', Type: 'nvarchar' },
        ],
        RelatedEntities: [
            { EntityID: PUBLICATIONS_ID, RelatedEntityID: REVIEWS_ID, RelatedEntity: 'Reviews', RelatedEntityJoinField: 'PublicationID' },
        ],
    });

    return {
        userViews,
        products,
        meetings,
        webinars,
        publications,
        venues,
        registrations,
        attendance,
        reviews,
        catalogOrders,
        categories,
        sharedA,
        sharedB,
        provider: md,
    };
}

describe('MJUserViewEntityServer SmartFilter IS-A related view traversal', () => {
    it('traverses IS-A descendants at multi-level depth, omits inherited columns on subtype views, and annotates shared-ID views & FKs', () => {
        const fx = createHierarchyFixture();
        const fullUser = makeUser(FULL_ROLE, 'full@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = fullUser;

        const templateData = serverView.BuildTemplateDataForTest(fx.products);
        const lines = templateData.relatedViewsDescription.split('\n');

        // Direct IS-A subtype (Meetings): annotated with shared-ID tag, retains ID + StartDate + VenueID, omits inherited ProductName & SKU
        const meetingsLine = lines.find(l => l.startsWith('* events.vwMeetings'));
        expect(meetingsLine).toBeDefined();
        expect(meetingsLine).toContain('[IS-A subtype of vwProducts; shares the same ID]');
        expect(meetingsLine).toContain('ID (uniqueidentifier)');
        expect(meetingsLine).toContain('StartDate (datetimeoffset)');
        expect(meetingsLine).toContain('VenueID (uniqueidentifier) (fkey to vwVenues)');
        expect(meetingsLine).not.toContain('ProductName');
        expect(meetingsLine).not.toContain('SKU');

        // Grandchild IS-A subtype (Webinars): annotated, retains ID + StreamUrl, omits inherited ProductName & StartDate
        const webinarsLine = lines.find(l => l.startsWith('* events.vwWebinars'));
        expect(webinarsLine).toBeDefined();
        expect(webinarsLine).toContain('[IS-A subtype of vwProducts; shares the same ID]');
        expect(webinarsLine).toContain('ID (uniqueidentifier)');
        expect(webinarsLine).toContain('StreamUrl (nvarchar)');
        expect(webinarsLine).not.toContain('ProductName');
        expect(webinarsLine).not.toContain('StartDate');

        // Related entity of direct subtype (Registrations): includes FK-level shared-ID hint
        const regsLine = lines.find(l => l.startsWith('* events.vwRegistrations'));
        expect(regsLine).toBeDefined();
        expect(regsLine).toContain('MeetingID (uniqueidentifier) (fkey to vwMeetings; same ID as vwProducts)');
        expect(regsLine).toContain('RegistrationStatus (nvarchar)');
        expect(regsLine).toContain('InternalFee (money)');

        // Related entity of grandchild subtype (Attendance Records): includes FK-level shared-ID hint
        const attLine = lines.find(l => l.startsWith('* events.vwAttendanceRecords'));
        expect(attLine).toBeDefined();
        expect(attLine).toContain('WebinarID (uniqueidentifier) (fkey to vwWebinars; same ID as vwProducts)');
        expect(attLine).toContain('MinutesWatched (int)');

        // Outgoing FK target of descendant (Venues) is NOT expanded as its own view line (R3 two-hop bound),
        // while VenueID retains its fkey hint on vwMeetings above.
        expect(lines.some(l => l.startsWith('* events.vwVenues'))).toBe(false);

        // Single-line deduplication: Catalog Orders is listed on both Products and Meetings, must appear once
        const catalogOrderLines = lines.filter(l => l.startsWith('* commerce.vwCatalogOrders'));
        expect(catalogOrderLines).toHaveLength(1);

        // Entity-ID deduplication (P6): Alpha Metrics and Beta Metrics share bare BaseView 'vwSharedMetrics' across schemas — both emitted
        expect(lines.some(l => l.startsWith('* alpha.vwSharedMetrics:'))).toBe(true);
        expect(lines.some(l => l.startsWith('* beta.vwSharedMetrics:'))).toBe(true);

        // Root itself is never emitted into relatedViewsDescription
        expect(lines.some(l => l.startsWith('* catalog.vwProducts'))).toBe(false);
    });

    it('traverses upward to IS-A parent relationships (including stale-metadata parent FK) without leaking sibling subtypes or sibling related views (P1)', () => {
        const fx = createHierarchyFixture();
        const fullUser = makeUser(FULL_ROLE, 'full@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = fullUser;

        const templateData = serverView.BuildTemplateDataForTest(fx.meetings);
        const lines = templateData.relatedViewsDescription.split('\n');

        // Parent (Products) tagged as IS-A parent: omits ProductName/SKU already on Meetings, keeps ID and stale-metadata CategoryID (absent from Meetings.Fields)
        const productsLine = lines.find(l => l.startsWith('* catalog.vwProducts'));
        expect(productsLine).toBeDefined();
        expect(productsLine).toContain('[IS-A parent of vwMeetings; shares the same ID]');
        expect(productsLine).toContain('ID (uniqueidentifier)');
        expect(productsLine).toContain('CategoryID (uniqueidentifier)');
        expect(productsLine).not.toContain('ProductName');
        expect(productsLine).not.toContain('SKU');

        // Parent's outgoing FK target (Categories) and parent's incoming RelatedEntities (Catalog Orders) included
        expect(lines.some(l => l.startsWith('* catalog.vwCategories'))).toBe(true);
        const ordersLine = lines.find(l => l.startsWith('* commerce.vwCatalogOrders'));
        expect(ordersLine).toBeDefined();
        expect(ordersLine).toContain('ProductID (uniqueidentifier) (fkey to vwProducts; same ID as vwMeetings)');

        // Own descendant (Webinars + Attendance Records) included
        expect(lines.some(l => l.startsWith('* events.vwWebinars'))).toBe(true);
        expect(lines.some(l => l.startsWith('* events.vwAttendanceRecords'))).toBe(true);

        // Sibling subtype (Publications) and its related entity (Reviews) MUST NOT leak via Products
        expect(lines.some(l => l.includes('vwPublications'))).toBe(false);
        expect(lines.some(l => l.includes('vwReviews'))).toBe(false);
    });

    it('fails closed downward when an intermediate IS-A subtype is unreadable (P5)', () => {
        const fx = createHierarchyFixture();
        const noMeetingsUser = makeUser(NO_MEETINGS_ROLE, 'nomeetings@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = noMeetingsUser;

        const templateData = serverView.BuildTemplateDataForTest(fx.products);
        const desc = templateData.relatedViewsDescription;

        // Meetings is unreadable -> Meetings, its outgoing FK target Venues, its related Registrations,
        // its child Webinars, AND Webinars' related Attendance Records must ALL be omitted.
        expect(desc).not.toContain('vwMeetings');
        expect(desc).not.toContain('vwVenues');
        expect(desc).not.toContain('vwRegistrations');
        expect(desc).not.toContain('vwWebinars');
        expect(desc).not.toContain('vwAttendanceRecords');
        expect(desc).not.toContain('beta.vwSharedMetrics');

        // Unrelated readable sibling branch (Publications -> Reviews) still works
        expect(desc).toContain('publishing.vwPublications');
        expect(desc).toContain('publishing.vwReviews');
    });

    it('fails closed upward when an intermediate IS-A parent is unreadable (P5)', () => {
        const fx = createHierarchyFixture();
        const noMeetingsUser = makeUser(NO_MEETINGS_ROLE, 'nomeetings@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = noMeetingsUser;

        // Viewing Webinars when intermediate parent Meetings is unreadable -> must stop before Products & Catalog Orders
        const templateData = serverView.BuildTemplateDataForTest(fx.webinars);
        const desc = templateData.relatedViewsDescription;

        expect(desc).not.toContain('vwMeetings');
        expect(desc).not.toContain('vwProducts');
        expect(desc).not.toContain('vwCatalogOrders');
        expect(desc).not.toContain('vwCategories');
        // Own direct related entity still included
        expect(desc).toContain('events.vwAttendanceRecords');
    });

    it('enforces FLS on IS-A subtype outgoing FK fields and on IS-A-inherited related view columns (P5)', () => {
        const fx = createHierarchyFixture();
        const limitedUser = makeUser(LIMITED_ROLE, 'limited@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = limitedUser;

        const templateData = serverView.BuildTemplateDataForTest(fx.products);
        const desc = templateData.relatedViewsDescription;

        // Meetings.VenueID is FLS-denied to LIMITED_ROLE -> neither VenueID nor vwVenues may appear
        expect(desc).not.toContain('VenueID');
        expect(desc).not.toContain('vwVenues');

        // Registrations is readable, but InternalFee is FLS-denied -> RegistrationStatus stays, InternalFee omitted
        expect(desc).toContain('events.vwRegistrations');
        expect(desc).toContain('RegistrationStatus (nvarchar)');
        expect(desc).not.toContain('InternalFee');
    });

    it('handles cyclic ParentID metadata safely and does not mutate EntityInfo arrays', () => {
        const entities: EntityInfo[] = [];
        const provider: Partial<IMetadataProvider> = {
            Entities: entities,
            EntityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo,
            EntityByID: (id: string) => entities.find(e => e.ID.toLowerCase() === id.toLowerCase()) as EntityInfo,
        };
        const md = provider as IMetadataProvider;

        const uv = new EntityInfo({
            ID: USER_VIEWS_ID,
            Name: 'MJ: User Views',
            SchemaName: '__mj',
            BaseView: 'vwUserViews',
            Fields: [{ ID: 'uv-1', EntityID: USER_VIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: User Views', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }, md);
        const cycleA = new EntityInfo({
            ID: 'C0000001-0000-4000-8000-000000000001',
            ParentID: 'C0000001-0000-4000-8000-000000000002',
            Name: 'Cycle A',
            SchemaName: 'test',
            BaseView: 'vwCycleA',
            Fields: [
                { ID: 'ca-1', EntityID: 'C0000001-0000-4000-8000-000000000001', Sequence: 1, Name: 'ID', Entity: 'Cycle A', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'ca-2', EntityID: 'C0000001-0000-4000-8000-000000000001', Sequence: 2, Name: 'CodeA', Entity: 'Cycle A', Type: 'nvarchar' },
            ],
        }, md);
        const cycleB = new EntityInfo({
            ID: 'C0000001-0000-4000-8000-000000000002',
            ParentID: 'C0000001-0000-4000-8000-000000000001',
            Name: 'Cycle B',
            SchemaName: 'test',
            BaseView: 'vwCycleB',
            Fields: [
                { ID: 'cb-1', EntityID: 'C0000001-0000-4000-8000-000000000002', Sequence: 1, Name: 'ID', Entity: 'Cycle B', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'cb-2', EntityID: 'C0000001-0000-4000-8000-000000000002', Sequence: 2, Name: 'CodeB', Entity: 'Cycle B', Type: 'nvarchar' },
            ],
        }, md);
        entities.push(uv, cycleA, cycleB);

        const fieldCountBefore = cycleA.Fields.length;
        const relCountBefore = cycleA.RelatedEntities.length;
        const serverView = new TestableUserViewServer(uv, md as never);

        const desc = serverView.BuildRelatedViewsDescriptionForTest(cycleA, md, ['vwCycleA']);
        expect(desc).toContain('test.vwCycleB');
        expect(desc).not.toContain('test.vwCycleA');
        expect(cycleA.Fields.length).toBe(fieldCountBefore);
        expect(cycleA.RelatedEntities.length).toBe(relCountBefore);
    });

    it('produces byte-identical output for a non-IS-A entity with both Pass-1 outgoing FKs and Pass-2 RelatedEntities fkey notes (R5 / E2)', () => {
        const fx = createHierarchyFixture();
        const fullUser = makeUser(FULL_ROLE, 'full@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = fullUser;

        // Build a non-IS-A root entity (Warehouses) with BOTH an outgoing FK (Pass 1 -> Categories)
        // AND an incoming RelatedEntity (Pass 2 -> Shipments) carrying both readable and unreadable FKs.
        const warehousesId = 'E0000001-0000-4000-8000-000000000001';
        const shipmentsId = 'E0000001-0000-4000-8000-000000000002';
        const secretCarriersId = 'E0000001-0000-4000-8000-000000000003';

        const warehouses = new EntityInfo({
            ID: warehousesId,
            Name: 'Warehouses',
            SchemaName: 'ops',
            BaseView: 'vwWarehouses',
            Permissions: [{ EntityID: warehousesId, RoleID: FULL_ROLE, CanRead: true }],
            Fields: [
                { ID: 'wh-1', EntityID: warehousesId, Sequence: 1, Name: 'ID', Entity: 'Warehouses', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'wh-2', EntityID: warehousesId, Sequence: 2, Name: 'CategoryID', Entity: 'Warehouses', Type: 'uniqueidentifier', RelatedEntityID: CATEGORIES_ID, RelatedEntity: 'Categories', RelatedEntityBaseView: 'vwCategories' },
            ],
            RelatedEntities: [
                { EntityID: warehousesId, RelatedEntityID: shipmentsId, RelatedEntity: 'Shipments', RelatedEntityJoinField: 'WarehouseID' },
            ],
        }, fx.provider);

        const secretCarriers = new EntityInfo({
            ID: secretCarriersId,
            Name: 'Secret Carriers',
            SchemaName: 'ops',
            BaseView: 'vwSecretCarriers',
            Permissions: [{ EntityID: secretCarriersId, RoleID: FULL_ROLE, CanRead: false }],
            Fields: [
                { ID: 'sc-1', EntityID: secretCarriersId, Sequence: 1, Name: 'ID', Entity: 'Secret Carriers', Type: 'uniqueidentifier', IsPrimaryKey: true },
            ],
        }, fx.provider);

        const shipments = new EntityInfo({
            ID: shipmentsId,
            Name: 'Shipments',
            SchemaName: 'ops',
            BaseView: 'vwShipments',
            Permissions: [{ EntityID: shipmentsId, RoleID: FULL_ROLE, CanRead: true }],
            Fields: [
                { ID: 'sh-1', EntityID: shipmentsId, Sequence: 1, Name: 'ID', Entity: 'Shipments', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'sh-2', EntityID: shipmentsId, Sequence: 2, Name: 'WarehouseID', Entity: 'Shipments', Type: 'uniqueidentifier', RelatedEntityID: warehousesId, RelatedEntity: 'Warehouses', RelatedEntityBaseView: 'vwWarehouses' },
                { ID: 'sh-3', EntityID: shipmentsId, Sequence: 3, Name: 'CarrierID', Entity: 'Shipments', Type: 'uniqueidentifier', RelatedEntityID: secretCarriersId, RelatedEntity: 'Secret Carriers', RelatedEntityBaseView: 'vwSecretCarriers' },
            ],
        }, fx.provider);

        fx.provider.Entities.push(warehouses, secretCarriers, shipments);

        const desc = serverView.BuildRelatedViewsDescriptionForTest(warehouses, fx.provider, ['vwWarehouses']);
        // Pass 1 emits Categories; Pass 2 emits Shipments with readable WarehouseID fkey note and suppresses unreadable CarrierID fkey note.
        expect(desc).toBe([
            '* catalog.vwCategories: ID (uniqueidentifier),CategoryName (nvarchar)',
            '* ops.vwShipments: ID (uniqueidentifier),WarehouseID (uniqueidentifier) (fkey to vwWarehouses),CarrierID (uniqueidentifier)',
        ].join('\n'));
    });

    it('C1: does not leak ancestor outgoing FK target when the inherited FK column is FLS-denied on the root', () => {
        const fx = createHierarchyFixture();
        // Add inherited CategoryID onto Meetings, FLS-denied for LIMITED_ROLE (readable on Products for FULL_ROLE & LIMITED_ROLE).
        const inheritedCatField = {
            ID: 'mtg-cat-denied',
            EntityID: MEETINGS_ID,
            Sequence: 9,
            Name: 'CategoryID',
            Entity: 'Meetings',
            Type: 'uniqueidentifier',
            RelatedEntityID: CATEGORIES_ID,
            RelatedEntity: 'Categories',
            RelatedEntityBaseView: 'vwCategories',
            EntityFieldPermissions: allowRoles('mtg-cat-denied', [FULL_ROLE]), // LIMITED_ROLE denied!
        };
        const meetingsWithDeniedCat = new EntityInfo({
            ID: MEETINGS_ID,
            ParentID: PRODUCTS_ID,
            Name: 'Meetings',
            SchemaName: 'events',
            BaseView: 'vwMeetings',
            EnableFieldLevelSecurity: true,
            Permissions: [
                { EntityID: MEETINGS_ID, RoleID: FULL_ROLE, CanRead: true },
                { EntityID: MEETINGS_ID, RoleID: LIMITED_ROLE, CanRead: true },
            ],
            Fields: [
                { ID: 'm-id', EntityID: MEETINGS_ID, Sequence: 1, Name: 'ID', Entity: 'Meetings', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowRoles('m-id') },
                { ID: 'm-date', EntityID: MEETINGS_ID, Sequence: 2, Name: 'EventDate', Entity: 'Meetings', Type: 'datetime', EntityFieldPermissions: allowRoles('m-date') },
                inheritedCatField,
            ],
        }, fx.provider);

        // Add a second readable stale-metadata FK on Products (TaxClassID -> TaxClasses, absent from Meetings.Fields)
        // as a positive control proving the ancestor FK branch runs while blocking FLS-denied CategoryID.
        const taxClassesId = 'C1000001-0000-4000-8000-000000000001';
        const taxClasses = new EntityInfo({
            ID: taxClassesId,
            Name: 'Tax Classes',
            SchemaName: 'catalog',
            BaseView: 'vwTaxClasses',
            Permissions: [
                { EntityID: taxClassesId, RoleID: FULL_ROLE, CanRead: true },
                { EntityID: taxClassesId, RoleID: LIMITED_ROLE, CanRead: true },
            ],
            Fields: [
                { ID: 'tc-1', EntityID: taxClassesId, Sequence: 1, Name: 'ID', Entity: 'Tax Classes', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'tc-2', EntityID: taxClassesId, Sequence: 2, Name: 'TaxCode', Entity: 'Tax Classes', Type: 'nvarchar' },
            ],
        }, fx.provider);
        const productsWithTax = new EntityInfo({
            ID: PRODUCTS_ID,
            Name: 'Products',
            SchemaName: 'catalog',
            BaseView: 'vwProducts',
            Permissions: [
                { EntityID: PRODUCTS_ID, RoleID: FULL_ROLE, CanRead: true },
                { EntityID: PRODUCTS_ID, RoleID: LIMITED_ROLE, CanRead: true },
            ],
            Fields: [
                { ID: 'p-id-c1', EntityID: PRODUCTS_ID, Sequence: 1, Name: 'ID', Entity: 'Products', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'p-name-c1', EntityID: PRODUCTS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Products', Type: 'nvarchar' },
                { ID: 'p-cat-c1', EntityID: PRODUCTS_ID, Sequence: 3, Name: 'CategoryID', Entity: 'Products', Type: 'uniqueidentifier', RelatedEntityID: CATEGORIES_ID, RelatedEntity: 'Categories', RelatedEntityBaseView: 'vwCategories' },
                { ID: 'p-tax-c1', EntityID: PRODUCTS_ID, Sequence: 4, Name: 'TaxClassID', Entity: 'Products', Type: 'uniqueidentifier', RelatedEntityID: taxClassesId, RelatedEntity: 'Tax Classes', RelatedEntityBaseView: 'vwTaxClasses' },
            ],
        }, fx.provider);
        fx.provider.Entities[fx.provider.Entities.findIndex(e => e.ID === PRODUCTS_ID)] = productsWithTax;
        fx.provider.Entities.push(taxClasses);

        // Swap Meetings in provider catalog
        const idx = fx.provider.Entities.findIndex(e => e.ID === MEETINGS_ID);
        fx.provider.Entities[idx] = meetingsWithDeniedCat;

        const limitedUser = makeUser(LIMITED_ROLE, 'limited@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = limitedUser;

        const desc = serverView.BuildRelatedViewsDescriptionForTest(meetingsWithDeniedCat, fx.provider, ['vwMeetings']);
        const limitedLines = desc.split('\n');
        const limitedProductsLine = limitedLines.find(l => l.startsWith('* catalog.vwProducts'));
        expect(limitedProductsLine).toBeDefined();
        // Pass 1 omits vwCategories because CategoryID is FLS-denied on Meetings; Step 3 MUST NOT re-emit vwCategories OR resurface CategoryID on vwProducts!
        expect(desc).not.toContain('vwCategories');
        expect(limitedProductsLine).not.toContain('CategoryID');
        expect(desc).not.toContain('CategoryID');
        // Stale-metadata column absent from Meetings.Fields (TaxClassID) remains visible on vwProducts AND reaches vwTaxClasses via Pass 3
        expect(limitedProductsLine).toContain('TaxClassID (uniqueidentifier)');
        expect(desc).toContain('catalog.vwTaxClasses');

        // Pass-1 control: same fixture with FULL_ROLE (where Meetings.CategoryID IS readable) emits vwCategories once via Pass 1
        serverView.ContextCurrentUser = makeUser(FULL_ROLE, 'full@example.com');
        const fullDesc = serverView.BuildRelatedViewsDescriptionForTest(meetingsWithDeniedCat, fx.provider, ['vwMeetings']);
        const categoryMatches = fullDesc.split('\n').filter(l => l.startsWith('* catalog.vwCategories:'));
        expect(categoryMatches).toHaveLength(1);
    });

    it('omits unreadable incoming RelatedEntities of readable IS-A descendants (guards emitIsAEntityView CanRead)', () => {
        const fx = createHierarchyFixture();
        const secretAuditId = 'E9000001-0000-4000-8000-000000000001';
        const secretAudit = new EntityInfo({
            ID: secretAuditId,
            Name: 'Secret Audit Logs',
            SchemaName: 'events',
            BaseView: 'vwSecretAuditLogs',
            Permissions: [
                { EntityID: secretAuditId, RoleID: FULL_ROLE, CanRead: true },
                { EntityID: secretAuditId, RoleID: LIMITED_ROLE, CanRead: false },
            ],
            Fields: [
                { ID: 'sal-1', EntityID: secretAuditId, Sequence: 1, Name: 'ID', Entity: 'Secret Audit Logs', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'sal-2', EntityID: secretAuditId, Sequence: 2, Name: 'WebinarID', Entity: 'Secret Audit Logs', Type: 'uniqueidentifier', RelatedEntityID: WEBINARS_ID, RelatedEntity: 'Webinars', RelatedEntityBaseView: 'vwWebinars' },
            ],
        }, fx.provider);
        fx.provider.Entities.push(secretAudit);
        const webinarsWithSecret = new EntityInfo({
            ID: WEBINARS_ID,
            ParentID: MEETINGS_ID,
            Name: 'Webinars',
            SchemaName: 'events',
            BaseView: 'vwWebinars',
            Permissions: ALL_ROLES.map(r => ({ EntityID: WEBINARS_ID, RoleID: r, CanRead: true })),
            Fields: [
                { ID: 'w-id-s', EntityID: WEBINARS_ID, Sequence: 1, Name: 'ID', Entity: 'Webinars', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'w-url-s', EntityID: WEBINARS_ID, Sequence: 2, Name: 'StreamUrl', Entity: 'Webinars', Type: 'nvarchar' },
            ],
            RelatedEntities: [
                { EntityID: WEBINARS_ID, RelatedEntityID: ATTENDANCE_ID, RelatedEntity: 'Attendance Records', RelatedEntityJoinField: 'WebinarID' },
                { EntityID: WEBINARS_ID, RelatedEntityID: secretAuditId, RelatedEntity: 'Secret Audit Logs', RelatedEntityJoinField: 'WebinarID' },
            ],
        }, fx.provider);
        fx.provider.Entities[fx.provider.Entities.findIndex(e => e.ID === WEBINARS_ID)] = webinarsWithSecret;

        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = makeUser(LIMITED_ROLE, 'limited@example.com');
        const limitedDesc = serverView.BuildRelatedViewsDescriptionForTest(fx.products, fx.provider, ['vwProducts']);
        expect(limitedDesc).toContain('events.vwWebinars');
        expect(limitedDesc).toContain('events.vwAttendanceRecords');
        expect(limitedDesc).not.toContain('vwSecretAuditLogs');

        // Positive control: FULL_ROLE can read Secret Audit Logs
        serverView.ContextCurrentUser = makeUser(FULL_ROLE, 'full@example.com');
        const fullDesc = serverView.BuildRelatedViewsDescriptionForTest(fx.products, fx.provider, ['vwProducts']);
        expect(fullDesc).toContain('events.vwSecretAuditLogs');
    });

    it('omits ancestor stale-metadata outgoing FK target when the FK field itself is FLS-denied on the ancestor (guards collectAncestorForeignKeyViews getReadableFields)', () => {
        const fx = createHierarchyFixture();
        const suppliersId = 'E9000001-0000-4000-8000-000000000002';
        const suppliers = new EntityInfo({
            ID: suppliersId,
            Name: 'Suppliers',
            SchemaName: 'catalog',
            BaseView: 'vwSuppliers',
            Permissions: [
                { EntityID: suppliersId, RoleID: FULL_ROLE, CanRead: true },
                { EntityID: suppliersId, RoleID: LIMITED_ROLE, CanRead: true },
            ],
            Fields: [
                { ID: 'sup-1', EntityID: suppliersId, Sequence: 1, Name: 'ID', Entity: 'Suppliers', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'sup-2', EntityID: suppliersId, Sequence: 2, Name: 'SupplierName', Entity: 'Suppliers', Type: 'nvarchar' },
            ],
        }, fx.provider);
        fx.provider.Entities.push(suppliers);
        const productsWithDeniedFk = new EntityInfo({
            ID: PRODUCTS_ID,
            Name: 'Products',
            SchemaName: 'catalog',
            BaseView: 'vwProducts',
            EnableFieldLevelSecurity: true,
            Permissions: [
                { EntityID: PRODUCTS_ID, RoleID: FULL_ROLE, CanRead: true },
                { EntityID: PRODUCTS_ID, RoleID: LIMITED_ROLE, CanRead: true },
            ],
            Fields: [
                { ID: 'p-id-dfk', EntityID: PRODUCTS_ID, Sequence: 1, Name: 'ID', Entity: 'Products', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowRoles('p-id-dfk') },
                { ID: 'p-name-dfk', EntityID: PRODUCTS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Products', Type: 'nvarchar', EntityFieldPermissions: allowRoles('p-name-dfk') },
                // Stale-metadata FK absent from Meetings.Fields, readable to FULL_ROLE only
                { ID: 'p-sup-dfk', EntityID: PRODUCTS_ID, Sequence: 3, Name: 'PrimarySupplierID', Entity: 'Products', Type: 'uniqueidentifier', RelatedEntityID: suppliersId, RelatedEntity: 'Suppliers', RelatedEntityBaseView: 'vwSuppliers', EntityFieldPermissions: allowRoles('p-sup-dfk', [FULL_ROLE]) },
            ],
        }, fx.provider);
        fx.provider.Entities[fx.provider.Entities.findIndex(e => e.ID === PRODUCTS_ID)] = productsWithDeniedFk;

        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = makeUser(LIMITED_ROLE, 'limited@example.com');
        const limitedDesc = serverView.BuildRelatedViewsDescriptionForTest(fx.meetings, fx.provider, ['vwMeetings']);
        expect(limitedDesc).toContain('catalog.vwProducts');
        expect(limitedDesc).not.toContain('vwSuppliers');
        expect(limitedDesc).not.toContain('PrimarySupplierID');

        // Positive control: FULL_ROLE can read Products.PrimarySupplierID so vwSuppliers IS emitted via Pass 3
        serverView.ContextCurrentUser = makeUser(FULL_ROLE, 'full@example.com');
        const fullDesc = serverView.BuildRelatedViewsDescriptionForTest(fx.meetings, fx.provider, ['vwMeetings']);
        expect(fullDesc).toContain('catalog.vwSuppliers');
        expect(fullDesc).toContain('PrimarySupplierID (uniqueidentifier)');
    });

    it('S1/S2: emits target once from Pass 1 when subtype carries inherited FK (common case), and allows ancestor FK when a different root column to the same target is FLS-denied', () => {
        const fx = createHierarchyFixture();
        // Common up-to-date metadata case: subtype carries inherited CategoryID (readable), emitted once from Pass 1 (not duplicated in Pass 3)
        const meetingsUpToDate = new EntityInfo({
            ID: MEETINGS_ID,
            ParentID: PRODUCTS_ID,
            Name: 'Meetings',
            SchemaName: 'events',
            BaseView: 'vwMeetings',
            EnableFieldLevelSecurity: true,
            Permissions: [
                { EntityID: MEETINGS_ID, RoleID: FULL_ROLE, CanRead: true },
                { EntityID: MEETINGS_ID, RoleID: LIMITED_ROLE, CanRead: true },
            ],
            Fields: [
                { ID: 'm-id2', EntityID: MEETINGS_ID, Sequence: 1, Name: 'ID', Entity: 'Meetings', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowRoles('m-id2') },
                { ID: 'm-cat2', EntityID: MEETINGS_ID, Sequence: 2, Name: 'CategoryID', Entity: 'Meetings', Type: 'uniqueidentifier', RelatedEntityID: CATEGORIES_ID, RelatedEntity: 'Categories', RelatedEntityBaseView: 'vwCategories', EntityFieldPermissions: allowRoles('m-cat2') },
            ],
        }, fx.provider);
        const idx = fx.provider.Entities.findIndex(e => e.ID === MEETINGS_ID);
        fx.provider.Entities[idx] = meetingsUpToDate;

        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = makeUser(FULL_ROLE, 'full@example.com');
        const upToDateDesc = serverView.BuildRelatedViewsDescriptionForTest(meetingsUpToDate, fx.provider, ['vwMeetings']);
        const upToDateLines = upToDateDesc.split('\n');
        // Pass 1 emits vwCategories first and exactly once (before ancestor vwProducts)
        expect(upToDateLines[0]).toContain('catalog.vwCategories');
        expect(upToDateLines.filter(l => l.startsWith('* catalog.vwCategories:'))).toHaveLength(1);

        // S1: subtype has a DIFFERENT FLS-denied FK (InternalCategoryID -> Categories) and lacks parent's readable CategoryID (stale metadata);
        // dropping allRootFkTargetIds ensures parent's readable CategoryID still reaches vwCategories.
        const meetingsDiffDenied = new EntityInfo({
            ID: MEETINGS_ID,
            ParentID: PRODUCTS_ID,
            Name: 'Meetings',
            SchemaName: 'events',
            BaseView: 'vwMeetings',
            EnableFieldLevelSecurity: true,
            Permissions: [{ EntityID: MEETINGS_ID, RoleID: LIMITED_ROLE, CanRead: true }],
            Fields: [
                { ID: 'm-id3', EntityID: MEETINGS_ID, Sequence: 1, Name: 'ID', Entity: 'Meetings', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowRoles('m-id3') },
                { ID: 'm-icat', EntityID: MEETINGS_ID, Sequence: 2, Name: 'InternalCategoryID', Entity: 'Meetings', Type: 'uniqueidentifier', RelatedEntityID: CATEGORIES_ID, RelatedEntity: 'Categories', RelatedEntityBaseView: 'vwCategories', EntityFieldPermissions: allowRoles('m-icat', [FULL_ROLE]) },
            ],
        }, fx.provider);
        fx.provider.Entities[idx] = meetingsDiffDenied;

        serverView.ContextCurrentUser = makeUser(LIMITED_ROLE, 'limited@example.com');
        const diffDeniedDesc = serverView.BuildRelatedViewsDescriptionForTest(meetingsDiffDenied, fx.provider, ['vwMeetings']);
        expect(diffDeniedDesc).toContain('catalog.vwCategories');
    });

    it('C3: excludes sibling/cousin subtypes targeted by an ancestor outgoing FK while keeping non-sibling ancestor FKs', () => {
        const fx = createHierarchyFixture();
        // Add an outgoing FK on Products pointing to sibling subtype Publications alongside legitimate CategoryID -> Categories
        const productsWithSiblingFk = new EntityInfo({
            ID: PRODUCTS_ID,
            Name: 'Products',
            SchemaName: 'catalog',
            BaseView: 'vwProducts',
            Permissions: [{ EntityID: PRODUCTS_ID, RoleID: FULL_ROLE, CanRead: true }],
            Fields: [
                { ID: 'p-id', EntityID: PRODUCTS_ID, Sequence: 1, Name: 'ID', Entity: 'Products', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'p-name', EntityID: PRODUCTS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Products', Type: 'nvarchar' },
                {
                    ID: 'p-cat-ctrl',
                    EntityID: PRODUCTS_ID,
                    Sequence: 3,
                    Name: 'CategoryID',
                    Entity: 'Products',
                    Type: 'uniqueidentifier',
                    RelatedEntityID: CATEGORIES_ID,
                    RelatedEntity: 'Categories',
                    RelatedEntityBaseView: 'vwCategories',
                },
                {
                    ID: 'p-feat-pub',
                    EntityID: PRODUCTS_ID,
                    Sequence: 4,
                    Name: 'FeaturedPublicationID',
                    Entity: 'Products',
                    Type: 'uniqueidentifier',
                    RelatedEntityID: PUBLICATIONS_ID,
                    RelatedEntity: 'Publications',
                    RelatedEntityBaseView: 'vwPublications',
                },
            ],
            RelatedEntities: [
                { EntityID: PRODUCTS_ID, RelatedEntityID: CATALOG_ORDERS_ID, RelatedEntity: 'Catalog Orders', RelatedEntityJoinField: 'ProductID' },
            ],
        }, fx.provider);
        const idx = fx.provider.Entities.findIndex(e => e.ID === PRODUCTS_ID);
        fx.provider.Entities[idx] = productsWithSiblingFk;

        const fullUser = makeUser(FULL_ROLE, 'full@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = fullUser;

        const desc = serverView.BuildRelatedViewsDescriptionForTest(fx.meetings, fx.provider, ['vwMeetings']);
        expect(desc).toContain('catalog.vwProducts');
        // Positive control (S3): non-sibling ancestor outgoing FK (Categories) IS emitted
        expect(desc).toContain('catalog.vwCategories');
        expect(desc).toContain('commerce.vwCatalogOrders');
        // Sibling subtype targeted by ancestor outgoing FK MUST be excluded
        expect(desc).not.toContain('vwPublications');
    });

    it('C4: aligns IS-A view tags and shared-ID FK hints with a pinned usable AlternateBaseView', () => {
        const fx = createHierarchyFixture();
        const productsWithAbv = new EntityInfo({
            ID: PRODUCTS_ID,
            Name: 'Products',
            SchemaName: 'catalog',
            BaseView: 'vwProducts',
            Permissions: [{ EntityID: PRODUCTS_ID, RoleID: FULL_ROLE, CanRead: true }],
            Fields: [
                { ID: 'p-id', EntityID: PRODUCTS_ID, Sequence: 1, Name: 'ID', Entity: 'Products', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'p-name', EntityID: PRODUCTS_ID, Sequence: 2, Name: 'ProductName', Entity: 'Products', Type: 'nvarchar' },
            ],
            AlternateBaseViews: [
                {
                    ID: 'abv-active-products',
                    EntityID: PRODUCTS_ID,
                    Name: 'Active Products',
                    DisplayName: 'Active Products',
                    ViewName: 'vwProducts_Active',
                    Description: 'Only active catalog products',
                    Status: 'Active',
                },
            ],
        }, fx.provider);
        const idx = fx.provider.Entities.findIndex(e => e.ID === PRODUCTS_ID);
        fx.provider.Entities[idx] = productsWithAbv;

        const fullUser = makeUser(FULL_ROLE, 'full@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = fullUser;
        serverView.OverrideAlternateBaseView = 'Active Products';

        const tpl = serverView.BuildTemplateDataForTest(productsWithAbv);
        expect(tpl.baseView).toBe('vwProducts_Active');
        expect(tpl.relatedViewsDescription).toContain('[IS-A subtype of vwProducts_Active; shares the same ID]');
        expect(tpl.relatedViewsDescription).toContain('(fkey to vwWebinars; same ID as vwProducts_Active)');
        expect(tpl.relatedViewsDescription).not.toContain('same ID as vwProducts)');
    });

    it('preserves subtype own __mj_ timestamps while omitting inherited parent data columns via ParentEntityFieldNames', () => {
        const entities: EntityInfo[] = [];
        const provider: Partial<IMetadataProvider> = {
            Entities: entities,
            EntityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo,
            EntityByID: (id: string) => entities.find(e => e.ID.toLowerCase() === id.toLowerCase()) as EntityInfo,
        };
        const md = provider as IMetadataProvider;

        const uv = new EntityInfo({
            ID: USER_VIEWS_ID,
            Name: 'MJ: User Views',
            SchemaName: '__mj',
            BaseView: 'vwUserViews',
            Fields: [{ ID: 'uv-m1', EntityID: USER_VIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: User Views', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }, md);
        const parentId = 'F1000001-0000-4000-8000-000000000001';
        const childId = 'F1000001-0000-4000-8000-000000000002';
        const parent = new EntityInfo({
            ID: parentId,
            Name: 'Assets',
            SchemaName: 'inv',
            BaseView: 'vwAssets',
            Fields: [
                { ID: 'a-1', EntityID: parentId, Sequence: 1, Name: 'ID', Entity: 'Assets', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'a-2', EntityID: parentId, Sequence: 2, Name: 'AssetTag', Entity: 'Assets', Type: 'nvarchar' },
                { ID: 'a-3', EntityID: parentId, Sequence: 3, Name: '__mj_CreatedAt', Entity: 'Assets', Type: 'datetimeoffset' },
                { ID: 'a-4', EntityID: parentId, Sequence: 4, Name: '__mj_UpdatedAt', Entity: 'Assets', Type: 'datetimeoffset' },
            ],
        }, md);
        const child = new EntityInfo({
            ID: childId,
            ParentID: parentId,
            Name: 'Vehicles',
            SchemaName: 'inv',
            BaseView: 'vwVehicles',
            Fields: [
                { ID: 'v-1', EntityID: childId, Sequence: 1, Name: 'ID', Entity: 'Vehicles', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'v-2', EntityID: childId, Sequence: 2, Name: 'AssetTag', Entity: 'Vehicles', Type: 'nvarchar' },
                { ID: 'v-3', EntityID: childId, Sequence: 3, Name: '__mj_CreatedAt', Entity: 'Vehicles', Type: 'datetimeoffset' },
                { ID: 'v-4', EntityID: childId, Sequence: 4, Name: '__mj_UpdatedAt', Entity: 'Vehicles', Type: 'datetimeoffset' },
                { ID: 'v-5', EntityID: childId, Sequence: 5, Name: 'VIN', Entity: 'Vehicles', Type: 'nvarchar' },
            ],
        }, md);
        entities.push(uv, parent, child);

        const serverView = new TestableUserViewServer(uv, md as never);
        // Subtype direction: Vehicles keeps PK ID, its own __mj_CreatedAt/__mj_UpdatedAt, and VIN, while omitting inherited AssetTag.
        const subtypeDesc = serverView.BuildRelatedViewsDescriptionForTest(parent, md, ['vwAssets']);
        expect(subtypeDesc).toBe(
            '* inv.vwVehicles [IS-A subtype of vwAssets; shares the same ID]: ID (uniqueidentifier),__mj_CreatedAt (datetimeoffset),__mj_UpdatedAt (datetimeoffset),VIN (nvarchar)'
        );

        // Ancestor direction (F1): Assets keeps PK ID and its own __mj_CreatedAt/__mj_UpdatedAt, while omitting AssetTag via Vehicles.ParentEntityFieldNames.
        const ancestorDesc = serverView.BuildRelatedViewsDescriptionForTest(child, md, ['vwVehicles']);
        expect(ancestorDesc).toBe(
            '* inv.vwAssets [IS-A parent of vwVehicles; shares the same ID]: ID (uniqueidentifier),__mj_CreatedAt (datetimeoffset),__mj_UpdatedAt (datetimeoffset)'
        );
    });

    it('suppresses fkey annotations on IS-A related views when the FK target is unreadable and handles mixed-case UUIDs across distinct EntityInfo instances (T1)', () => {
        const entities: EntityInfo[] = [];
        // Distinct lower/upper EntityInfo instances for the same logical entity IDs so that
        // UUIDMap/UUIDSet/UUIDsEqual MUST match case-insensitively (a plain Map/Set would fail!).
        const parentLower = 'f2000001-0000-4000-8000-000000000001';
        const childUpper = 'F2000001-0000-4000-8000-000000000002';
        const linkLower = 'f2000001-0000-4000-8000-000000000003';
        const secretUpper = 'F2000001-0000-4000-8000-000000000004';

        const byIdOverrides = new Map<string, EntityInfo>();
        const provider: Partial<IMetadataProvider> = {
            Entities: entities,
            EntityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo,
            EntityByID: (id: string) => byIdOverrides.get(id) ?? entities.find(e => e.ID.toLowerCase() === id.toLowerCase()) as EntityInfo,
        };
        const md = provider as IMetadataProvider;

        const uv = new EntityInfo({
            ID: USER_VIEWS_ID,
            Name: 'MJ: User Views',
            SchemaName: '__mj',
            BaseView: 'vwUserViews',
            Fields: [{ ID: 'uv-mc', EntityID: USER_VIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: User Views', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }, md);

        const parent = new EntityInfo({
            ID: parentLower,
            Name: 'Entries',
            SchemaName: 'app',
            BaseView: 'vwEntries',
            Permissions: [{ EntityID: parentLower, RoleID: LIMITED_ROLE, CanRead: true }],
            Fields: [{ ID: 'e-1', EntityID: parentLower, Sequence: 1, Name: 'ID', Entity: 'Entries', Type: 'uniqueidentifier', IsPrimaryKey: true }],
            RelatedEntities: [
                { EntityID: parentLower, RelatedEntityID: linkLower, RelatedEntity: 'Entry Logs', RelatedEntityJoinField: 'EntryID' },
            ],
        }, md);
        const child = new EntityInfo({
            ID: childUpper,
            ParentID: parentLower.toUpperCase(),
            Name: 'Special Entries',
            SchemaName: 'app',
            BaseView: 'vwSpecialEntries',
            Permissions: [{ EntityID: childUpper, RoleID: LIMITED_ROLE, CanRead: true }],
            Fields: [
                { ID: 'se-1', EntityID: childUpper, Sequence: 1, Name: 'ID', Entity: 'Special Entries', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'se-2', EntityID: childUpper, Sequence: 2, Name: 'SpecialCode', Entity: 'Special Entries', Type: 'nvarchar' },
            ],
            RelatedEntities: [
                { EntityID: childUpper, RelatedEntityID: linkLower.toUpperCase(), RelatedEntity: 'Entry Logs', RelatedEntityJoinField: 'SpecialEntryID' },
            ],
        }, md);
        // Distinct EntityInfo instance for Special Entries with LOWERCASE ID returned by EntityByID(childUpper.toLowerCase()):
        // isaRelativeById holds childUpper; formatRelatedViewField looks up fkTarget.ID (lowercase) -> plain Map.has() would miss!
        const childLowerInstance = new EntityInfo({
            ID: childUpper.toLowerCase(),
            ParentID: parentLower,
            Name: 'Special Entries',
            SchemaName: 'app',
            BaseView: 'vwSpecialEntries',
            Permissions: [{ EntityID: childUpper.toLowerCase(), RoleID: LIMITED_ROLE, CanRead: true }],
            Fields: [
                { ID: 'se-1', EntityID: childUpper.toLowerCase(), Sequence: 1, Name: 'ID', Entity: 'Special Entries', Type: 'uniqueidentifier', IsPrimaryKey: true },
            ],
        }, md);
        byIdOverrides.set(childUpper.toLowerCase(), childLowerInstance);

        const secret = new EntityInfo({
            ID: secretUpper,
            Name: 'Restricted Vaults',
            SchemaName: 'app',
            BaseView: 'vwRestrictedVaults',
            Permissions: [{ EntityID: secretUpper, RoleID: LIMITED_ROLE, CanRead: false }],
            Fields: [{ ID: 'rv-1', EntityID: secretUpper, Sequence: 1, Name: 'ID', Entity: 'Restricted Vaults', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }, md);
        const link = new EntityInfo({
            ID: linkLower,
            Name: 'Entry Logs',
            SchemaName: 'app',
            BaseView: 'vwEntryLogs',
            Permissions: [{ EntityID: linkLower, RoleID: LIMITED_ROLE, CanRead: true }],
            Fields: [
                { ID: 'el-1', EntityID: linkLower, Sequence: 1, Name: 'ID', Entity: 'Entry Logs', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'el-2', EntityID: linkLower, Sequence: 2, Name: 'SpecialEntryID', Entity: 'Entry Logs', Type: 'uniqueidentifier', RelatedEntityID: childUpper.toLowerCase(), RelatedEntity: 'Special Entries', RelatedEntityBaseView: 'vwSpecialEntries' },
                { ID: 'el-3', EntityID: linkLower, Sequence: 3, Name: 'VaultID', Entity: 'Entry Logs', Type: 'uniqueidentifier', RelatedEntityID: secretUpper.toLowerCase(), RelatedEntity: 'Restricted Vaults', RelatedEntityBaseView: 'vwRestrictedVaults' },
            ],
        }, md);
        // Distinct UPPERCASE-ID instance of Entry Logs returned when Pass 3 resolves RelatedEntityID = linkLower.toUpperCase():
        // Pass 2 added linkLower to processedEntityIds; Pass 3 checks processedEntityIds.Has(linkUpperInstance.ID) -> plain Set.has() would emit a duplicate!
        const linkUpperInstance = new EntityInfo({
            ID: linkLower.toUpperCase(),
            Name: 'Entry Logs',
            SchemaName: 'app',
            BaseView: 'vwEntryLogs',
            Permissions: [{ EntityID: linkLower.toUpperCase(), RoleID: LIMITED_ROLE, CanRead: true }],
            Fields: [
                { ID: 'el-1', EntityID: linkLower.toUpperCase(), Sequence: 1, Name: 'ID', Entity: 'Entry Logs', Type: 'uniqueidentifier', IsPrimaryKey: true },
            ],
        }, md);
        byIdOverrides.set(linkLower.toUpperCase(), linkUpperInstance);

        entities.push(uv, parent, child, secret, link);

        const limitedUser = makeUser(LIMITED_ROLE, 'limited@example.com');
        const serverView = new TestableUserViewServer(uv, md as never);
        serverView.ContextCurrentUser = limitedUser;

        const desc = serverView.BuildRelatedViewsDescriptionForTest(parent, md, ['vwEntries']);
        expect(desc).toContain('app.vwSpecialEntries [IS-A subtype of vwEntries; shares the same ID]');
        // Proves UUIDMap matched lowercase fkTarget.ID against uppercase childUpper stored in isaRelativeById
        expect(desc).toContain('SpecialEntryID (uniqueidentifier) (fkey to vwSpecialEntries; same ID as vwEntries)');
        // Proves UUIDSet deduplicated linkLower (Pass 2) against linkUpperInstance.ID (Pass 3)
        expect(desc.split('\n').filter(l => l.startsWith('* app.vwEntryLogs:'))).toHaveLength(1);
        // Unreadable FK target Restricted Vaults must NOT be annotated
        expect(desc).toContain('VaultID (uniqueidentifier)');
        expect(desc).not.toContain('vwRestrictedVaults');
    });

    it('traverses upward from a leaf root across a fully readable 3-level chain (stale-metadata ancestor FKs) while excluding all cousin branches', () => {
        const fx = createHierarchyFixture();
        // Add a cousin subtype under Publications (Products -> Publications -> Journals <- JournalIssues)
        // to prove multi-level cousin views never leak when viewing leaf root Webinars.
        const journalsId = 'F3000001-0000-4000-8000-000000000001';
        const journalIssuesId = 'F3000001-0000-4000-8000-000000000002';
        const journals = new EntityInfo({
            ID: journalsId,
            ParentID: PUBLICATIONS_ID,
            Name: 'Journals',
            SchemaName: 'catalog',
            BaseView: 'vwJournals',
            Permissions: [{ EntityID: journalsId, RoleID: FULL_ROLE, CanRead: true }],
            Fields: [
                { ID: 'j-1', EntityID: journalsId, Sequence: 1, Name: 'ID', Entity: 'Journals', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'j-2', EntityID: journalsId, Sequence: 2, Name: 'ISSN', Entity: 'Journals', Type: 'nvarchar' },
            ],
            RelatedEntities: [
                { EntityID: journalsId, RelatedEntityID: journalIssuesId, RelatedEntity: 'Journal Issues', RelatedEntityJoinField: 'JournalID' },
            ],
        }, fx.provider);
        const journalIssues = new EntityInfo({
            ID: journalIssuesId,
            Name: 'Journal Issues',
            SchemaName: 'catalog',
            BaseView: 'vwJournalIssues',
            Permissions: [{ EntityID: journalIssuesId, RoleID: FULL_ROLE, CanRead: true }],
            Fields: [
                { ID: 'ji-1', EntityID: journalIssuesId, Sequence: 1, Name: 'ID', Entity: 'Journal Issues', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'ji-2', EntityID: journalIssuesId, Sequence: 2, Name: 'JournalID', Entity: 'Journal Issues', Type: 'uniqueidentifier', RelatedEntityID: journalsId, RelatedEntity: 'Journals', RelatedEntityBaseView: 'vwJournals' },
            ],
        }, fx.provider);
        fx.provider.Entities.push(journals, journalIssues);

        const fullUser = makeUser(FULL_ROLE, 'full@example.com');
        const serverView = new TestableUserViewServer(fx.userViews, fx.provider as never);
        serverView.ContextCurrentUser = fullUser;

        const desc = serverView.BuildRelatedViewsDescriptionForTest(fx.webinars, fx.provider, ['vwWebinars']);
        // Direct related view of leaf Webinars
        expect(desc).toContain('events.vwAttendanceRecords');
        // Ancestor 1 (Meetings) + its related view Registrations
        expect(desc).toContain('events.vwMeetings [IS-A parent of vwWebinars; shares the same ID]');
        expect(desc).toContain('events.vwRegistrations');
        // Ancestor 2 (Products) + its related view Catalog Orders + its outgoing FK Categories
        expect(desc).toContain('catalog.vwProducts [IS-A parent of vwWebinars; shares the same ID]');
        expect(desc).toContain('commerce.vwCatalogOrders');
        expect(desc).toContain('catalog.vwCategories');
        // Cousin branches MUST NOT leak
        expect(desc).not.toContain('vwPublications');
        expect(desc).not.toContain('vwReviews');
        expect(desc).not.toContain('vwJournals');
        expect(desc).not.toContain('vwJournalIssues');
    });

    it('handles overlapping subtypes (AllowMultipleSubtypes = true) identically to disjoint subtypes', () => {
        const entities: EntityInfo[] = [];
        const provider: Partial<IMetadataProvider> = {
            Entities: entities,
            EntityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo,
            EntityByID: (id: string) => entities.find(e => e.ID.toLowerCase() === id.toLowerCase()) as EntityInfo,
        };
        const md = provider as IMetadataProvider;

        const uv = new EntityInfo({
            ID: USER_VIEWS_ID,
            Name: 'MJ: User Views',
            SchemaName: '__mj',
            BaseView: 'vwUserViews',
            Fields: [{ ID: 'uv-o1', EntityID: USER_VIEWS_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: User Views', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }, md);
        const root = new EntityInfo({
            ID: 'D0000001-0000-4000-8000-000000000001',
            Name: 'Base Items',
            SchemaName: 'core',
            BaseView: 'vwBaseItems',
            AllowMultipleSubtypes: true,
            Fields: [
                { ID: 'bi-1', EntityID: 'D0000001-0000-4000-8000-000000000001', Sequence: 1, Name: 'ID', Entity: 'Base Items', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'bi-2', EntityID: 'D0000001-0000-4000-8000-000000000001', Sequence: 2, Name: 'Title', Entity: 'Base Items', Type: 'nvarchar' },
            ],
        }, md);
        const subA = new EntityInfo({
            ID: 'D0000001-0000-4000-8000-000000000002',
            ParentID: 'D0000001-0000-4000-8000-000000000001',
            Name: 'Subtype A',
            SchemaName: 'core',
            BaseView: 'vwSubtypeA',
            Fields: [
                { ID: 'sa-1', EntityID: 'D0000001-0000-4000-8000-000000000002', Sequence: 1, Name: 'ID', Entity: 'Subtype A', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'sa-2', EntityID: 'D0000001-0000-4000-8000-000000000002', Sequence: 2, Name: 'Title', Entity: 'Subtype A', Type: 'nvarchar' },
                { ID: 'sa-3', EntityID: 'D0000001-0000-4000-8000-000000000002', Sequence: 3, Name: 'FlagA', Entity: 'Subtype A', Type: 'bit' },
            ],
            RelatedEntities: [
                { EntityID: 'D0000001-0000-4000-8000-000000000002', RelatedEntityID: 'D0000001-0000-4000-8000-000000000004', RelatedEntity: 'Child Links A', RelatedEntityJoinField: 'SubAID' },
            ],
        }, md);
        const subB = new EntityInfo({
            ID: 'D0000001-0000-4000-8000-000000000003',
            ParentID: 'D0000001-0000-4000-8000-000000000001',
            Name: 'Subtype B',
            SchemaName: 'core',
            BaseView: 'vwSubtypeB',
            Fields: [
                { ID: 'sb-1', EntityID: 'D0000001-0000-4000-8000-000000000003', Sequence: 1, Name: 'ID', Entity: 'Subtype B', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'sb-2', EntityID: 'D0000001-0000-4000-8000-000000000003', Sequence: 2, Name: 'FlagB', Entity: 'Subtype B', Type: 'bit' },
            ],
            RelatedEntities: [
                { EntityID: 'D0000001-0000-4000-8000-000000000003', RelatedEntityID: 'D0000001-0000-4000-8000-000000000005', RelatedEntity: 'Child Links B', RelatedEntityJoinField: 'SubBID' },
            ],
        }, md);
        const linksA = new EntityInfo({
            ID: 'D0000001-0000-4000-8000-000000000004',
            Name: 'Child Links A',
            SchemaName: 'core',
            BaseView: 'vwChildLinksA',
            Fields: [
                { ID: 'la-1', EntityID: 'D0000001-0000-4000-8000-000000000004', Sequence: 1, Name: 'ID', Entity: 'Child Links A', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'la-2', EntityID: 'D0000001-0000-4000-8000-000000000004', Sequence: 2, Name: 'SubAID', Entity: 'Child Links A', Type: 'uniqueidentifier', RelatedEntityID: 'D0000001-0000-4000-8000-000000000002', RelatedEntity: 'Subtype A', RelatedEntityBaseView: 'vwSubtypeA' },
            ],
        }, md);
        const linksB = new EntityInfo({
            ID: 'D0000001-0000-4000-8000-000000000005',
            Name: 'Child Links B',
            SchemaName: 'core',
            BaseView: 'vwChildLinksB',
            Fields: [
                { ID: 'lb-1', EntityID: 'D0000001-0000-4000-8000-000000000005', Sequence: 1, Name: 'ID', Entity: 'Child Links B', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'lb-2', EntityID: 'D0000001-0000-4000-8000-000000000005', Sequence: 2, Name: 'SubBID', Entity: 'Child Links B', Type: 'uniqueidentifier', RelatedEntityID: 'D0000001-0000-4000-8000-000000000003', RelatedEntity: 'Subtype B', RelatedEntityBaseView: 'vwSubtypeB' },
            ],
        }, md);
        entities.push(uv, root, subA, subB, linksA, linksB);

        const serverView = new TestableUserViewServer(uv, md as never);
        // From overlapping root: both subtypes and their related views appear
        const rootDesc = serverView.BuildRelatedViewsDescriptionForTest(root, md, ['vwBaseItems']);
        expect(rootDesc).toContain('core.vwChildLinksA');
        expect(rootDesc).toContain('SubAID (uniqueidentifier) (fkey to vwSubtypeA; same ID as vwBaseItems)');
        expect(rootDesc).toContain('core.vwChildLinksB');
        expect(rootDesc).toContain('SubBID (uniqueidentifier) (fkey to vwSubtypeB; same ID as vwBaseItems)');

        // From Subtype A: sibling Subtype B and Child Links B MUST NOT leak even when AllowMultipleSubtypes is true
        const subADesc = serverView.BuildRelatedViewsDescriptionForTest(subA, md, ['vwSubtypeA']);
        expect(subADesc).toContain('core.vwChildLinksA');
        expect(subADesc).not.toContain('vwSubtypeB');
        expect(subADesc).not.toContain('vwChildLinksB');
    });
});
