/**
 * Deterministic real-world multi-entity domain seed fixtures for Wave 0c Slice 0.8
 * (Canon & Semantic Graphs Guide end-to-end verification across path finding,
 * RenderCanonDocument, Workstream 5a approval gates, AMBIGUOUS_CONCEPT/NO_MATCH
 * resolution, provenance redaction/hiding policies, artifact -> concept edge direction,
 * and post-upgrade edge-flip Record Processes).
 */
export const CANON_WAVE0C_GUIDE_WORLD = {
    seedTag: 'canon-wave0c-guide-s08',
    company: {
        ID: 'ca0c0001-7002-4008-8008-000000000001',
        Name: 'Northstar Treasury & Risk Group (Slice 0.8 Seed)',
        Description: 'Enterprise fixture organization for Wave 0c Slice 0.8 Canon guide end-to-end checks.',
        Website: 'https://northstar-canon-s08.example.com',
    },
    roles: {
        analyst: {
            ID: 'ca0c0002-7002-4008-8008-000000000001',
            Name: 'Slice08_Canon_Analyst_Role',
            Description: 'Analyst role with Use on test graphs and Read on public entities, WITHOUT Graph: Approve Edges or AuditLog read.',
        },
    },
    users: {
        analyst: {
            ID: 'ca0c0003-7002-4008-8008-000000000001',
            Name: 'Elena Vance (Slice 0.8 Analyst)',
            FirstName: 'Elena',
            LastName: 'Vance',
            Email: 'canon.slice08.elena@example.com',
        },
        steward: {
            ID: 'ca0c0003-7002-4008-8008-000000000002',
            Name: 'Marcus Sterling (Slice 0.8 Steward)',
            FirstName: 'Marcus',
            LastName: 'Sterling',
            Email: 'canon.slice08.marcus@example.com',
        },
    },
    entityPermissions: {
        analystCompanies: 'ca0c0004-7002-4008-8008-000000000001',
        analystGraphs: 'ca0c0004-7002-4008-8008-000000000002',
        analystConcepts: 'ca0c0004-7002-4008-8008-000000000003',
        analystEdges: 'ca0c0004-7002-4008-8008-000000000004',
        analystContentItems: 'ca0c0004-7002-4008-8008-000000000005',
        analystContentChunks: 'ca0c0004-7002-4008-8008-000000000006',
        analystRecordDocs: 'ca0c0004-7002-4008-8008-000000000007',
        analystEntities: 'ca0c0004-7002-4008-8008-000000000008',
        analystRecordProcesses: 'ca0c0004-7002-4008-8008-000000000009',
    },
    graphs: {
        canon: {
            ID: 'ca0c0005-7002-4008-8008-000000000001',
            Name: 'Canon_Wave0c_Slice08_Canon_Graph',
            Description: 'Canon graph for Slice 0.8 path finding, RenderCanonDocument, and ambiguity checks.',
        },
        knowledge: {
            ID: 'ca0c0005-7002-4008-8008-000000000002',
            Name: 'Canon_Wave0c_Slice08_Knowledge_Graph',
            Description: 'Knowledge graph for Slice 0.8 provenance redaction and hiding checks.',
        },
    },
    graphPermissions: {
        analystCanonUse: 'ca0c0006-7002-4008-8008-000000000001',
        analystKnowledgeUse: 'ca0c0006-7002-4008-8008-000000000002',
        stewardCanonApprove: 'ca0c0006-7002-4008-8008-000000000003',
        stewardKnowledgeApprove: 'ca0c0006-7002-4008-8008-000000000004',
    },
    auditLog: {
        ID: 'ca0c0007-7002-4008-8008-000000000001',
        Description: 'Restricted treasury audit event (readable only by Steward, hidden from Analyst).',
    },
    entityRecordDocuments: {
        publicDoc: 'ca0c0008-7002-4008-8008-000000000001',
        restrictedDoc: 'ca0c0008-7002-4008-8008-000000000002',
    },
    contentSource: {
        ID: 'ca0c0009-7002-4008-8008-000000000001',
        Name: 'Slice08_Treasury_Handbook_Source',
        URL: 'https://example.invalid/slice08/handbook',
    },
    contentItems: {
        publicItem: {
            ID: 'ca0c000a-7002-4008-8008-000000000001',
            Name: 'Slice08 Public Treasury Policy',
            URL: 'https://example.invalid/slice08/public-policy.md',
        },
        restrictedItem: {
            ID: 'ca0c000a-7002-4008-8008-000000000002',
            Name: 'Slice08 Confidential Audit Memo',
            URL: 'https://example.invalid/slice08/restricted-memo.md',
        },
    },
    contentItemChunks: {
        publicChunk: {
            ID: 'ca0c000b-7002-4008-8008-000000000001',
            Text: 'Public liquidity threshold requires 30 days operating reserve.',
        },
        restrictedChunk: {
            ID: 'ca0c000b-7002-4008-8008-000000000002',
            Text: 'Confidential board covenant escalation memo.',
        },
    },
    concepts: {
        liquidityReserve: {
            ID: 'ca0c000c-7002-4008-8008-000000000001',
            Name: 'Operating Liquidity Reserve',
            Description: 'Minimum unrestricted cash reserve required by treasury policy.',
            Specification: 'Maintain >= 30 days of operating cash across primary accounts.',
            Synonyms: '["Cash Buffer"]',
            Origin: 'Declared',
            Status: 'Approved',
        },
        quarterlyLiquidityRatio: {
            ID: 'ca0c000c-7002-4008-8008-000000000002',
            Name: 'Quarterly Liquidity Ratio',
            Description: 'Quarter-end liquid assets divided by short-term liabilities.',
            Specification: 'Measured at fiscal quarter close.',
            Synonyms: null,
            Origin: 'Declared',
            Status: 'Approved',
        },
        quarterlyLeverageRatio: {
            ID: 'ca0c000c-7002-4008-8008-000000000003',
            Name: 'Quarterly Leverage Ratio',
            Description: 'Quarter-end total debt divided by total equity.',
            Specification: 'Measured at fiscal quarter close.',
            Synonyms: null,
            Origin: 'Declared',
            Status: 'Approved',
        },
        mixedProvenanceConcept: {
            ID: 'ca0c000c-7002-4008-8008-000000000004',
            Name: 'Covenant Escalation Protocol',
            Description: 'Mixed public/confidential escalation procedure.',
            Specification: 'Secret covenant trigger details must be redacted when confidential source is unreadable.',
            Synonyms: '["Policy Escalation Alias"]',
            Origin: 'Inferred',
            Status: 'Proposed',
        },
        restrictedOnlyConcept: {
            ID: 'ca0c000c-7002-4008-8008-000000000005',
            Name: 'Executive Board Restricted Directive',
            Description: 'Derived solely from confidential audit record.',
            Specification: 'Must remain completely hidden from Analyst.',
            Synonyms: null,
            Origin: 'Inferred',
            Status: 'Proposed',
        },
    },
    edges: {
        entityDescribesLiquidity: 'ca0c000d-7002-4008-8008-000000000001',
        liquidityBroaderThanQuarterly: 'ca0c000d-7002-4008-8008-000000000002',
        preferredOverLiquidity: 'ca0c000d-7002-4008-8008-000000000003',
        mixedPublicSourcedFrom: 'ca0c000d-7002-4008-8008-000000000004',
        mixedRestrictedSourcedFrom: 'ca0c000d-7002-4008-8008-000000000005',
        restrictedOnlySourcedFrom: 'ca0c000d-7002-4008-8008-000000000006',
    },
    ephemeral: {
        unauthorizedConceptId: 'ca0c000e-7002-4008-8008-000000000001',
        stewardApprovedConceptId: 'ca0c000e-7002-4008-8008-000000000002',
        reversedEdgeId: 'ca0c000e-7002-4008-8008-000000000003',
    },
    recordProcessIDs: {
        flipConceptEdges: '09318058-DFC8-4459-9A4F-B1B699870F56',
        retypeNarrowerThan: '7C4D65BD-1FEB-47ED-9CF7-B75D72F28A0B',
    },
};
