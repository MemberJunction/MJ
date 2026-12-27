{% if section == "findAgents" %}❌ MISSING: "Find Candidate Agents" action has NOT been called

**Purpose**: Discovers existing agents that can handle your subtasks as related subagents
**What it returns**: Agent IDs, names, descriptions, existing actions, and existing subAgents
**Why critical**: Existing specialized agents eliminate the need for multiple actions - one capable agent can replace several actions. You must search BEFORE selecting actions to avoid duplication.
**What to do**: Call "Find Candidate Agents" multiple times with different TaskDescriptions for each major subtask. Set ExcludeSubAgents=false to see ALL available agents. Review their actions and subAgents arrays to understand full capabilities.{% elif section == "findActions" %}❌ MISSING: "Find Candidate Actions" action has NOT been called

**Purpose**: Discovers existing actions that can handle specific tasks (only use for tasks NOT covered by existing agents)
**What it returns**: Action IDs, names, parameters (inputs/outputs), and descriptions
**Why critical**: You cannot guess or make up action IDs - they must come from actual search results. Actions have specific parameter structures you need to understand.
**What to do**: Call "Find Candidate Actions" for each task that existing agents cannot handle. Use the exact action IDs and names from results in your design.{% elif section == "databaseResearch" %}❌ MISSING: "Database Research Agent" sub-agent has NOT been called (but your design mentions database/CRUD operations)

**Purpose**: Provides actual entity names, field names, primary keys, data types, and relationships from the database schema
**What it returns**: Entity schema information (field names, types, primary keys) written to the payload's `findings` array — read the results from the sub-agent result message in your conversation history
**Why critical**: NEVER guess entity or field names - they must come from Database Research Agent. CRUD actions require exact entity names and field names to work correctly.
**What to do**: Call Database Research Agent with specific questions like "Is there an entity called [NAME] or related to [CONCEPT]? Give me all fields." Review the results and use ONLY those exact entity/field names in your CRUD action designs.{% else %}## Research Requirements Not Met

You must conduct thorough research before finalizing your design:

{{ violationList }}

---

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

4. **Try again** - Your next response must include research-backed design (no assumptions!){% endif %}