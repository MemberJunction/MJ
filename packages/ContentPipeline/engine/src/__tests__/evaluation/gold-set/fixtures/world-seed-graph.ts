import type {
    ExistingGraphConceptSeed,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphTypeDescriptor,
} from '@memberjunction/content-pipeline-base';

/**
 * Multi-entity domain world fixture spanning organizations, people, roles, permissions,
 * graphs, and content sources for end-to-end `GraphStage` + gold-set evaluation checks.
 */
export interface WorldSeedOrganization {
    readonly ID: string;
    readonly Name: string;
    readonly Domain: string;
}

export interface WorldSeedPerson {
    readonly ID: string;
    readonly OrganizationID: string;
    readonly FullName: string;
    readonly Email: string;
    readonly RoleID: string;
}

export interface WorldSeedRole {
    readonly ID: string;
    readonly Name: string;
    readonly CanApproveCanon: boolean;
    readonly CanReadGraph: boolean;
}

export interface WorldSeedGraphPermission {
    readonly GraphID: string;
    readonly RoleID: string;
    readonly CanRead: boolean;
    readonly CanUse: boolean;
    readonly CanApprove: boolean;
}

export const WORLD_SEED_GRAPH = {
    Organizations: [
        { ID: 'org-canon-01', Name: 'Blue Cypress Governance Guild', Domain: 'Governance & Policy' },
        { ID: 'org-canon-02', Name: 'Meridian SaaS Finance Co', Domain: 'Finance & Metrics' },
    ] satisfies readonly WorldSeedOrganization[],
    Roles: [
        { ID: 'role-steward', Name: 'Canon Steward', CanApproveCanon: true, CanReadGraph: true },
        { ID: 'role-reader', Name: 'UI Graph Reader', CanApproveCanon: false, CanReadGraph: true },
        { ID: 'role-restricted', Name: 'Restricted External Contractor', CanApproveCanon: false, CanReadGraph: false },
    ] satisfies readonly WorldSeedRole[],
    People: [
        {
            ID: 'user-steward-01',
            OrganizationID: 'org-canon-01',
            FullName: 'Avery Steward',
            Email: 'avery.steward@example.invalid',
            RoleID: 'role-steward',
        },
        {
            ID: 'user-reader-01',
            OrganizationID: 'org-canon-02',
            FullName: 'Jordan Analyst',
            Email: 'jordan.analyst@example.invalid',
            RoleID: 'role-reader',
        },
        {
            ID: 'user-restricted-01',
            OrganizationID: 'org-canon-02',
            FullName: 'Casey Contractor',
            Email: 'casey.contractor@example.invalid',
            RoleID: 'role-restricted',
        },
    ] satisfies readonly WorldSeedPerson[],
    GraphTypes: {
        Canon: {
            ID: 'gt-canon',
            Name: 'Canon',
            IsCanon: true,
            Rank: 10,
            DefaultAuthorityTierID: 'gat-sop',
            DefaultConceptTaxonomyMode: 'propose-only',
            DefaultGroundingMode: 'full-canon',
        } satisfies GraphTypeDescriptor,
        ConstrainedKnowledge: {
            ID: 'gt-knowledge-constrained',
            Name: 'Knowledge',
            IsCanon: false,
            Rank: 20,
            DefaultAuthorityTierID: 'gat-ref',
            DefaultConceptTaxonomyMode: 'constrained',
            DefaultGroundingMode: 'none',
        } satisfies GraphTypeDescriptor,
    },
    GraphPermissions: [
        { GraphID: 'GRAPH-CANON-WORLD', RoleID: 'role-steward', CanRead: true, CanUse: true, CanApprove: true },
        { GraphID: 'GRAPH-CANON-WORLD', RoleID: 'role-reader', CanRead: true, CanUse: true, CanApprove: false },
        { GraphID: 'GRAPH-CANON-WORLD', RoleID: 'role-restricted', CanRead: false, CanUse: false, CanApprove: false },
    ] satisfies readonly WorldSeedGraphPermission[],
    ConceptTypes: [
        { ID: 'gct-policy', Name: 'Policy', Rank: 10 },
        { ID: 'gct-metric', Name: 'Metric', Rank: 20 },
        { ID: 'gct-process', Name: 'Process', Rank: 30 },
        { ID: 'gct-role', Name: 'Role', Rank: 40 },
        { ID: 'gct-domain', Name: 'Domain', Rank: 50 },
        { ID: 'gct-term', Name: 'Term', Rank: 60 },
    ] satisfies readonly GraphConceptTypeDescriptor[],
    AuthorityTiers: [
        { ID: 'gat-bylaws', Name: 'Bylaws', Rank: 100 },
        { ID: 'gat-board', Name: 'BoardPolicy', Rank: 80 },
        { ID: 'gat-sop', Name: 'ExecutiveSOP', Rank: 60 },
        { ID: 'gat-dept', Name: 'DepartmentPractice', Rank: 40 },
        { ID: 'gat-ref', Name: 'Reference', Rank: 20 },
    ] satisfies readonly GraphAuthorityTierDescriptor[],
    PreseededApprovedConcepts: [
        {
            ConceptID: 'concept-approved-grace',
            Name: 'Membership Grace Period',
            ConceptType: 'Policy',
            ConceptTypeID: 'gct-policy',
            Synonyms: ['Dues Grace Window', 'Late Renewal Grace Period'],
            Description: 'Approved 60-day dues grace window prior to membership suspension.',
            AuthorityTier: 'Bylaws',
            AuthorityTierID: 'gat-bylaws',
            Status: 'Approved',
        },
    ] satisfies readonly ExistingGraphConceptSeed[],
};
