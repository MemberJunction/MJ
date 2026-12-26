// @world-module core-mj/coagent-prompt-run-rls
/**
 * Deterministic real-world multi-entity domain seed fixtures for co-agent
 * `AIPromptRun` persistence and usage/cost rollup under `rlsEnforcement.mode = 'sensitive'`.
 *
 * Covers 28 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles (`CA_RLS_UI_Operator`, `CA_RLS_Developer`, `CA_RLS_Restricted`) + EntityPermission grants
 * - 4 Users (UI Operator, Developer Author, Cross-Tenant UI Reviewer, Zero-Role Anonymous Visitor) + UserRole links
 * - 2 AI Vendors (`OpenAI`, `Google`) + 2 AI Models (`gpt-realtime`, `gemini-live`) + 2 AI Model Cost schedules
 * - 2 AI Prompts + 2 AI Agents (`Realtime Co-Agent`, `Research Analyst Target`)
 * - 2 Conversations + 2 Agent Sessions
 * - 1 Unlinked standalone `AIPromptRun` fixture for adversarial RLS read-isolation checks
 */

export const COAGENT_PROMPT_RUN_RLS_WORLD = {
    seedRunTag: 'coagent-prompt-run-rls-world-v1',
    systemUserId: '65734224-3911-4F7D-847C-1B5D90A0B999',
    companies: [
        {
            ID: '11000003-7301-4001-8001-000000000001',
            Name: 'Meridian Advisory Partners (CA-RLS Seed)',
            Description: 'Enterprise advisory practice running voice co-agent sessions.',
            Website: 'https://meridian-advisory.example.com',
        },
        {
            ID: '11000003-7301-4001-8001-000000000002',
            Name: 'Apex BioSystems (CA-RLS Seed)',
            Description: 'Clinical operations tenant isolated under sensitive RLS.',
            Website: 'https://apex-biosystems.example.com',
        },
        {
            ID: '11000003-7301-4001-8001-000000000003',
            Name: 'Cascadia Logistics (CA-RLS Seed)',
            Description: 'Supply chain command center voice assistant tenant.',
            Website: 'https://cascadia-logistics.example.com',
        },
    ],
    roles: [
        {
            ID: '22000003-7301-4001-8001-000000000001',
            Name: 'UI',
            SeedRoleName: 'CA_RLS_UI_Operator',
            Description: 'UI operator role subject to UI: Own AI Prompt Runs RLS.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000003-7301-4001-8001-000000000002',
            Name: 'Developer',
            SeedRoleName: 'CA_RLS_Developer',
            Description: 'Developer role subject to UI: Own AI Prompt Runs RLS.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000003-7301-4001-8001-000000000003',
            Name: 'NoAccess',
            SeedRoleName: 'CA_RLS_Restricted',
            Description: 'Role with zero AI run grants for fail-closed boundary checks.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000003-7301-4001-8001-000000000001',
            Name: 'Maya Lin (CA-RLS UI Operator)',
            FirstName: 'Maya',
            LastName: 'Lin',
            Email: 'ca.maya.lin@example.com',
            CompanyID: '11000003-7301-4001-8001-000000000001',
            RoleID: '22000003-7301-4001-8001-000000000001',
            EffectiveRoles: ['UI'],
        },
        {
            ID: '33000003-7301-4001-8001-000000000002',
            Name: 'Noah Patel (CA-RLS Developer)',
            FirstName: 'Noah',
            LastName: 'Patel',
            Email: 'ca.noah.patel@example.com',
            CompanyID: '11000003-7301-4001-8001-000000000002',
            RoleID: '22000003-7301-4001-8001-000000000002',
            EffectiveRoles: ['Developer'],
        },
        {
            ID: '33000003-7301-4001-8001-000000000003',
            Name: 'Claire Bennett (CA-RLS Cross-Tenant UI)',
            FirstName: 'Claire',
            LastName: 'Bennett',
            Email: 'ca.claire.bennett@example.com',
            CompanyID: '11000003-7301-4001-8001-000000000003',
            RoleID: '22000003-7301-4001-8001-000000000001',
            EffectiveRoles: ['UI'],
        },
        {
            ID: '33000003-7301-4001-8001-000000000004',
            Name: 'Anonymous Visitor (CA-RLS Roleless)',
            FirstName: 'Anonymous',
            LastName: 'Visitor',
            Email: 'ca.anon.visitor@example.com',
            CompanyID: '11000003-7301-4001-8001-000000000001',
            RoleID: null,
            EffectiveRoles: [],
        },
    ],
    aiVendors: [
        {
            ID: '44000003-7301-4001-8001-000000000001',
            Name: 'OpenAI (CA-RLS Seed)',
        },
        {
            ID: '44000003-7301-4001-8001-000000000002',
            Name: 'Google (CA-RLS Seed)',
        },
    ],
    aiModels: [
        {
            ID: '55000003-7301-4001-8001-000000000001',
            Name: 'GPT-4o Realtime (CA-RLS Seed)',
            VendorID: '44000003-7301-4001-8001-000000000001',
            InputPricePer1M: 5.0,
            OutputPricePer1M: 20.0,
            Currency: 'USD',
        },
        {
            ID: '55000003-7301-4001-8001-000000000002',
            Name: 'Gemini Live (CA-RLS Seed)',
            VendorID: '44000003-7301-4001-8001-000000000002',
            InputPricePer1M: 2.0,
            OutputPricePer1M: 8.0,
            Currency: 'USD',
        },
    ],
    aiPrompts: [
        {
            ID: '66000003-7301-4001-8001-000000000001',
            Name: 'Realtime Co-Agent System Prompt (CA-RLS Seed)',
        },
        {
            ID: '66000003-7301-4001-8001-000000000002',
            Name: 'Target Research Agent Prompt (CA-RLS Seed)',
        },
    ],
    aiAgents: [
        {
            ID: '77000003-7301-4001-8001-000000000001',
            Name: 'Realtime Co-Agent (CA-RLS Seed)',
            Type: 'Realtime',
            SystemPromptID: '66000003-7301-4001-8001-000000000001',
        },
        {
            ID: '77000003-7301-4001-8001-000000000002',
            Name: 'Research Analyst Agent (CA-RLS Seed)',
            Type: 'Loop',
            SystemPromptID: '66000003-7301-4001-8001-000000000002',
        },
    ],
    conversations: [
        {
            ID: '88000003-7301-4001-8001-000000000001',
            Name: 'Q4 Portfolio Voice Review (Meridian)',
            UserID: '33000003-7301-4001-8001-000000000001',
        },
        {
            ID: '88000003-7301-4001-8001-000000000002',
            Name: 'Clinical Trial Briefing (Apex)',
            UserID: '33000003-7301-4001-8001-000000000002',
        },
    ],
    agentSessions: [
        {
            ID: '99000003-7301-4001-8001-000000000001',
            ConversationID: '88000003-7301-4001-8001-000000000001',
            UserID: '33000003-7301-4001-8001-000000000001',
            AgentID: '77000003-7301-4001-8001-000000000001',
            Status: 'Active',
        },
        {
            ID: '99000003-7301-4001-8001-000000000002',
            ConversationID: '88000003-7301-4001-8001-000000000002',
            UserID: '33000003-7301-4001-8001-000000000002',
            AgentID: '77000003-7301-4001-8001-000000000001',
            Status: 'Active',
        },
    ],
    standalonePromptRun: {
        ID: 'aa000003-7301-4001-8001-000000000001',
        PromptID: '66000003-7301-4001-8001-000000000002',
        ModelID: '55000003-7301-4001-8001-000000000001',
        VendorID: '44000003-7301-4001-8001-000000000001',
        AgentID: '77000003-7301-4001-8001-000000000002',
        UserID: '33000003-7301-4001-8001-000000000001',
        Status: 'Running',
    },
};

export function countSeededCoAgentRlsWorldRecords() {
    return (
        COAGENT_PROMPT_RUN_RLS_WORLD.companies.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.roles.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.users.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.aiVendors.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.aiModels.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.aiPrompts.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.aiAgents.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.conversations.length +
        COAGENT_PROMPT_RUN_RLS_WORLD.agentSessions.length +
        1 // standalonePromptRun
    );
}
