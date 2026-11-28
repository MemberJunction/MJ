/**
 * Deterministic multi-entity domain seed fixtures for Wave 0b Slice 0.4
 * (Memory Scope Isolation, BaseAIEngine _agentNotes Cache, MemoryManagerAgent Hardening,
 * MJActionEntityServer Code Approval & RuntimeActionExecutor Limits) integration checks.
 *
 * Spans two organizations (Acme + Beta), multiple users (Alice + Bob), multiple agents,
 * multi-scope AI Agent Notes (Active, Provisional, Pending, expired Pending), conversations
 * with direct ConversationDetail.UserRating feedback, and Runtime/Generated Actions.
 */
export const CANON_WAVE0B_MEMORY_ACTION_WORLD = {
    seedTag: 'canon-wave0b-memory-action-s04',
    companies: {
        acme: {
            ID: 'ca040001-0001-4004-8004-000000000001',
            Name: 'Acme Enterprise Analytics (Slice 0.4 Seed)',
            Description: 'Primary tenant company for Slice 0.4 memory isolation checks.',
        },
        beta: {
            ID: 'ca040001-0002-4004-8004-000000000002',
            Name: 'Beta Ventures Group (Slice 0.4 Seed)',
            Description: 'Secondary tenant company for cross-company isolation checks.',
        },
    },
    users: {
        alice: {
            ID: 'ca040002-0001-4004-8004-000000000001',
            Name: 'Alice Mercer (Slice 0.4)',
            FirstName: 'Alice',
            LastName: 'Mercer',
            Email: 'canon.slice04.alice@example.com',
        },
        bob: {
            ID: 'ca040002-0002-4004-8004-000000000002',
            Name: 'Bob Sterling (Slice 0.4)',
            FirstName: 'Bob',
            LastName: 'Sterling',
            Email: 'canon.slice04.bob@example.com',
        },
    },
    agents: {
        alpha: {
            ID: 'ca040003-0001-4004-8004-000000000001',
            Name: 'Slice04_Memory_Alpha_Agent',
            Description: 'Primary agent fixture for Slice 0.4 memory scoping & cache tests.',
        },
        beta: {
            ID: 'ca040003-0002-4004-8004-000000000002',
            Name: 'Slice04_Memory_Beta_Agent',
            Description: 'Secondary agent fixture for cross-agent boundary verification.',
        },
    },
    notes: {
        globalActive: 'ca040004-0001-4004-8004-000000000001',
        aliceAcmeActive: 'ca040004-0002-4004-8004-000000000002',
        aliceAcmeProvisional: 'ca040004-0003-4004-8004-000000000003',
        bobAcmeActive: 'ca040004-0004-4004-8004-000000000004',
        aliceBetaActive: 'ca040004-0005-4004-8004-000000000005',
        pendingExpired: 'ca040004-0006-4004-8004-000000000006',
        pendingActiveReview: 'ca040004-0007-4004-8004-000000000007',
        transitionLifecycle: 'ca040004-0008-4004-8004-000000000008',
    },
    conversation: {
        ID: 'ca040005-0001-4004-8004-000000000001',
        detailID: 'ca040006-0001-4004-8004-000000000001',
    },
    actions: {
        runtimeActionID: 'ca040007-0001-4004-8004-000000000001',
        generatedActionID: 'ca040007-0002-4004-8004-000000000002',
    },
};
