import { BaseAgent, RenderMetadataPromptTemplate } from '@memberjunction/ai-agents';
import { ExecuteAgentParams, BaseAgentNextStep } from '@memberjunction/ai-core-plus';
import { MJAIAgentRunEntityExtended, MJAIAgentRunStepEntityExtended, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { RegisterClass } from '@memberjunction/global';

/** Minimal payload shape read by {@link PlanningDesignerAgent} during research-gate validation. */
export interface PlanningDesignerPayload {
    ID?: string;
    FunctionalRequirements?: string;
    TechnicalDesign?: string;
    modificationPlan?: string;
}

/** Seeded `MJ: AI Prompts` name for Planning Designer research-gate retry instructions. */
export const PLANNING_DESIGNER_RESEARCH_GATE_PROMPT_NAME = 'Planning Designer - Research Gate Retry Instructions';

const DATABASE_OPS_RE =
    /\b(create record|update record|delete record|crud|database|entity|entityname|save to|store in|persist|write to database|update priority|create new record|insert into)\b/i;

const CONNECTED_ACCOUNT_RE =
    /\b(outlook|microsoft\s*365|m365|gmail|google\s*workspace|google\s*calendar|slack|teams|inbox|connected\s+account|oauth|calendar|zoom|hubspot|linear|github)\b/i;

const CONNECTED_ACCOUNT_GUIDANCE_RE =
    /\b(connected\s+account|binding|enablebindingrequests|scope\s+preset|read\s+only|draft\s*(&|and)\s*organize|full\s+send|least[\s-]privilege|minimal[\s-]privilege)\b/i;

const PROTECTED_INBOX_ENTITY_RE =
    /\bmj:\s*inbox\s+(threads?|messages?|entity\s+links?|accounts?|rules?)\b/i;

const RAW_INBOX_CRUD_RE = /\b((?:get|create|update|delete)\s+record|run\s+ad-?hoc\s+query)\b/i;

const MODIFICATION_ADDS_CAPABILITY_RE =
    /\b(add\s+(existing\s+)?action|add\s+(existing\s+|new\s+|child\s+|related\s+)?sub-?agent|append\s+to\s+`?(actions|subagents)`?)\b/i;

const FALLBACK_CONNECTED_ACCOUNT_GUIDANCE_VIOLATION = `❌ MISSING: Connected Accounts & Least-Privilege Policy section

**Why critical**: Your design accesses personal Connected Accounts / Inbox / Messaging / Calendar capabilities, but does not specify Connected Account binding and least-privilege scope requirements.
**What to do**:
1. Document which provider(s) are needed (from CONNECTED_ACCOUNT_TYPES, e.g. Microsoft 365, Google, Slack).
2. Map the narrowest recommended bundle to the individual scopes in the Connect Account wizard. Use these labels as guidance only. **Read Only** (default), **Draft & Organize** (drafts/labels without sending), or **Full Send & Act** (only if explicitly requested, paired with user confirmation).
3. Recommend setting \`AgentTypePromptParams: { "enableBindingRequests": true }\` on interactive Loop agents so MemberJunction can surface \`#8305\` Universal Binding Request Cards inline in chat.`;

const FALLBACK_INBOX_BINDING_GUARD_VIOLATION = `❌ SECURITY VIOLATION: Raw CRUD action proposed for personal Inbox entities

**Why critical**: MemberJunction enforces the \`#8324\` Entity-Layer Agent Inbox Binding Guard fail-closed on \`MJ: Inbox Threads\`, \`MJ: Inbox Messages\`, \`MJ: Inbox Entity Links\`, \`MJ: Inbox Accounts\`, and \`MJ: Inbox Rules\`. Attaching raw \`Get Record\` or \`Run Ad-hoc Query\` violates least privilege and fails closed for unbound agents.
**What to do**: Remove \`Get Record\` / \`Run Ad-hoc Query\` for Inbox access. Discover dedicated user-scoped Inbox or Communication actions via "Find Candidate Actions" and document the required per-user Connected Account binding + minimal scopes.`;

const FALLBACK_FIND_AGENTS_VIOLATION = `❌ MISSING: "Find Candidate Agents" action has NOT been called

**Purpose**: Discovers existing agents that can handle your subtasks as related subagents
**What it returns**: Agent IDs, names, descriptions, existing actions, and existing subAgents
**Why critical**: Existing specialized agents eliminate the need for multiple actions - one capable agent can replace several actions. You must search BEFORE selecting actions to avoid duplication.
**What to do**: Call "Find Candidate Agents" multiple times with different TaskDescriptions for each major subtask. Set ExcludeSubAgents=false to see ALL available agents. Review their actions and subAgents arrays to understand full capabilities.`;

const FALLBACK_FIND_ACTIONS_VIOLATION = `❌ MISSING: "Find Candidate Actions" action has NOT been called

**Purpose**: Discovers existing actions that can handle specific tasks (only use for tasks NOT covered by existing agents)
**What it returns**: Action IDs, names, parameters (inputs/outputs), and descriptions
**Why critical**: You cannot guess or make up action IDs - they must come from actual search results. Actions have specific parameter structures you need to understand.
**What to do**: Call "Find Candidate Actions" for each task that existing agents cannot handle. Use the exact action IDs and names from results in your design.`;

const FALLBACK_DATABASE_RESEARCH_VIOLATION = `❌ MISSING: "Database Research Agent" sub-agent has NOT been called (but your design mentions database/CRUD operations)

**Purpose**: Provides actual entity names, field names, primary keys, data types, and relationships from the database schema
**What it returns**: Entity schema information (field names, types, primary keys) written to the payload's \`findings\` array — read the results from the sub-agent result message in your conversation history
**Why critical**: NEVER guess entity or field names - they must come from Database Research Agent. CRUD actions require exact entity names and field names to work correctly.
**What to do**: Call Database Research Agent with specific questions like "Is there an entity called [NAME] or related to [CONCEPT]? Give me all fields." Review the results and use ONLY those exact entity/field names in your CRUD action designs.`;

const FALLBACK_RESEARCH_VIOLATIONS_HEADER = '## Research Requirements Not Met\n\nYou must conduct thorough research before finalizing your design:\n\n';
const FALLBACK_RESEARCH_VIOLATIONS_FOOTER = `\n\n---

**Next Steps - Complete Research Process**:

1. **Call each missing research action/agent listed above** (in order shown)

2. **Review research results carefully**:
   - "Find Candidate Agents": Check each agent's actions and subAgents arrays - if an agent can handle multiple subtasks, use it instead of individual actions
   - "Find Candidate Actions": Note the exact action IDs and parameter structures - you'll need these exact IDs in your design
   - "Database Research Agent": Copy the exact entity names and field names - use ONLY these in your CRUD action instructions

3. **Update your design based on actual research findings**:
   - Replace any guessed/assumed names with actual IDs and names from research
   - Remove redundant actions if subagents already provide those capabilities
   - Maximize reuse of existing agents to simplify your design
   - For CRUD actions: Include exact entity names and field names in the agent prompt

4. **Try again** - Your next response must include research-backed design (no assumptions!)`;

/**
 * Planning Designer Agent - Designs agent architectures by researching existing capabilities
 *
 * This agent creates TechnicalDesign or modificationPlan by researching available
 * actions, agents, and database entities. It overrides validateSuccessNextStep to
 * enforce that required research actions are called before finalizing designs.
 *
 * Key responsibilities:
 * - Force discovery of existing agents before selecting actions
 * - Force discovery of available actions before designing
 * - Force database schema research for CRUD operations
 * - Prevent hallucination of non-existent entities/actions
 * - Ensure designs are research-backed, not assumption-based
 */
@RegisterClass(BaseAgent, 'AgentPlanningDesigner')
export class PlanningDesignerAgent extends BaseAgent {

    protected override async validateSuccessNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended
    ): Promise<BaseAgentNextStep<P>> {
        // 1. Call base validation first (checks MinExecutionsPerRun, FinalPayloadValidation)
        const baseValidation = await super.validateSuccessNextStep(params, nextStep, currentPayload, agentRun, currentStep);
        if (baseValidation.step === 'Retry') {
            return baseValidation;
        }

        // 2. Check if required research actions were called
        const researchViolations = await this.checkResearchRequirements(
            params.agent,
            agentRun,
            currentPayload as PlanningDesignerPayload | null | undefined
        );

        if (researchViolations.length > 0) {
            console.log('🚫 Planning Designer: Research requirements not met:', researchViolations);
            return {
                ...nextStep,
                step: 'Retry',
                retryInstructions: this.formatResearchViolations(researchViolations)
            };
        }

        console.log('✅ Planning Designer: All research requirements met');
        return nextStep;
    }

    /**
     * Checks if Planning Designer called required research actions/agents and honored
     * Connected Account least-privilege + `#8324` Entity-Layer Binding Guard policies.
     */
    protected async checkResearchRequirements(
        _agent: MJAIAgentEntityExtended,
        agentRun: MJAIAgentRunEntityExtended,
        currentPayload: PlanningDesignerPayload | null | undefined
    ): Promise<string[]> {
        const violations: string[] = [];

        // Hardcoded IDs for required research capabilities (from metadata)
        const FIND_CANDIDATE_AGENTS_ACTION_ID = 'EF610103-E48D-4D9C-8DA2-1CF5B05F8AB6';
        const FIND_CANDIDATE_ACTIONS_ACTION_ID = 'FD932133-CB1D-4C96-8EFC-14F0C8CE045B';
        const DATABASE_RESEARCH_AGENT_ID = '746CD1E8-CB8D-49A4-BE69-D0F208A0B462';

        // Get execution counts using hardcoded IDs
        const findAgentsCount = await this.getActionExecutionCount(agentRun.ID, FIND_CANDIDATE_AGENTS_ACTION_ID);
        const findActionsCount = await this.getActionExecutionCount(agentRun.ID, FIND_CANDIDATE_ACTIONS_ACTION_ID);
        const dbResearchCount = await this.getSubAgentExecutionCount(agentRun.ID, DATABASE_RESEARCH_AGENT_ID);

        const isPromptOrRemovalOnlyModification = this.isPromptOrRemovalOnlyModification(currentPayload);

        // Find Candidate Agents is MANDATORY on creation and capability-adding modifications
        if (!isPromptOrRemovalOnlyModification && findAgentsCount === 0) {
            violations.push(
                RenderMetadataPromptTemplate(PLANNING_DESIGNER_RESEARCH_GATE_PROMPT_NAME, { section: 'findAgents' }) ??
                    FALLBACK_FIND_AGENTS_VIOLATION
            );
        }

        // Find Candidate Actions is MANDATORY on creation and capability-adding modifications
        if (!isPromptOrRemovalOnlyModification && findActionsCount === 0) {
            violations.push(
                RenderMetadataPromptTemplate(PLANNING_DESIGNER_RESEARCH_GATE_PROMPT_NAME, { section: 'findActions' }) ??
                    FALLBACK_FIND_ACTIONS_VIOLATION
            );
        }

        // Database Research Agent is REQUIRED if design mentions CRUD/database operations
        const designText = this.getDesignText(currentPayload);
        if (this.mentionsDatabaseOperations(designText) && dbResearchCount === 0) {
            violations.push(
                RenderMetadataPromptTemplate(PLANNING_DESIGNER_RESEARCH_GATE_PROMPT_NAME, { section: 'databaseResearch' }) ??
                    FALLBACK_DATABASE_RESEARCH_VIOLATION
            );
        }

        this.checkConnectedAccountAndSecurityRequirements(currentPayload, violations);

        return violations;
    }

    /**
     * Returns true when Planning Designer is in modification mode and only editing prompts,
     * metadata fields, or removing redundant items (no new actions or sub-agents added).
     */
    protected isPromptOrRemovalOnlyModification(payload: PlanningDesignerPayload | null | undefined): boolean {
        if (!payload?.modificationPlan || !payload.ID) {
            return false;
        }
        return !MODIFICATION_ADDS_CAPABILITY_RE.test(payload.modificationPlan);
    }

    /**
     * Checks that designs involving personal Connected Accounts or protected Inbox entities
     * respect `#8324` Entity-Layer Binding Guard and document least-privilege scope requirements.
     */
    protected checkConnectedAccountAndSecurityRequirements(
        payload: PlanningDesignerPayload | null | undefined,
        violations: string[]
    ): void {
        // A repair plan supersedes the old design. Remove only explicit disconnection clauses,
        // keeping additions in the same sentence subject to both checks.
        const plan = payload?.modificationPlan?.trim() || payload?.TechnicalDesign || '';
        const outputPlan = plan.split(/(?:[.;!\n]|\b(?:and|then|but)\b)\s*/i)
            .filter(clause => !/^\s*(?:[-*\d.)]+\s*)?(?:remove|detach|revoke|drop|disable)\s+(?:the\s+)?(?:action\s+)?[`*'"]*(?:get\s+record|run\s+ad-?hoc\s+query)\b/i.test(clause)
                || /\b(?:add|attach|grant|use|enable|keep)\b/i.test(clause))
            .join(' ').trim();
        if (outputPlan.length === 0) {
            return;
        }

        if (PROTECTED_INBOX_ENTITY_RE.test(outputPlan) && RAW_INBOX_CRUD_RE.test(outputPlan)) {
            violations.push(
                RenderMetadataPromptTemplate(PLANNING_DESIGNER_RESEARCH_GATE_PROMPT_NAME, { section: 'inboxBindingGuard' }) ??
                    FALLBACK_INBOX_BINDING_GUARD_VIOLATION
            );
        }

        const fullContextText = payload?.modificationPlan ? outputPlan : this.getDesignText(payload);
        if (CONNECTED_ACCOUNT_RE.test(fullContextText) && !CONNECTED_ACCOUNT_GUIDANCE_RE.test(outputPlan)) {
            violations.push(
                RenderMetadataPromptTemplate(PLANNING_DESIGNER_RESEARCH_GATE_PROMPT_NAME, { section: 'connectedAccounts' }) ??
                    FALLBACK_CONNECTED_ACCOUNT_GUIDANCE_VIOLATION
            );
        }
    }

    /**
     * Extracts design text from payload (FunctionalRequirements, TechnicalDesign, or modificationPlan)
     */
    protected getDesignText(payload: PlanningDesignerPayload | null | undefined): string {
        if (!payload) {
            return '';
        }

        // Check all possible fields that might mention database operations:
        // - FunctionalRequirements (from Requirements Analyst - may mention data storage needs)
        // - TechnicalDesign (creation mode - the design document)
        // - modificationPlan (modification mode - the change plan)
        const functionalRequirements = payload.FunctionalRequirements || '';
        const technicalDesign = payload.TechnicalDesign || '';
        const modificationPlan = payload.modificationPlan || '';

        return `${functionalRequirements} ${technicalDesign} ${modificationPlan}`.toLowerCase();
    }

    /**
     * Checks if text mentions database operations that require entity knowledge
     */
    protected mentionsDatabaseOperations(text: string): boolean {
        return DATABASE_OPS_RE.test(text);
    }

    /**
     * Formats research violations into clear, actionable retry instructions
     */
    protected formatResearchViolations(violations: string[]): string {
        const violationList = violations.map((v, idx) => `${idx + 1}. ${v}`).join('\n\n');
        const rendered = RenderMetadataPromptTemplate(PLANNING_DESIGNER_RESEARCH_GATE_PROMPT_NAME, {
            section: 'summary',
            violationList,
        });
        if (rendered) {
            return rendered;
        }
        return FALLBACK_RESEARCH_VIOLATIONS_HEADER + violationList + FALLBACK_RESEARCH_VIOLATIONS_FOOTER;
    }
}
