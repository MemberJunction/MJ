import { BaseAgent, PayloadManager } from '@memberjunction/ai-agents';
import {
    ExecuteAgentParams,
    BaseAgentNextStep,
    AgentSpec,
    AgentActionSpec,
    AgentStep,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import { MJActionEntity, MJAIAgentEntity } from '@memberjunction/core-entities';
import { LogError, RunView } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual, UUIDSet, IsValidUUID } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { ValidateLoopStep, ValidateFlowGraph } from '../flow-step-validation';
import { LOOP_AGENT_TYPE_ID, FLOW_AGENT_TYPE_ID } from '../agent-spec-diagnostics';

/**
 * The model type a Decision step's prompt runs on: the name of an `MJ: AI Model Types` row, and what
 * the decision runner requires (`AIDecisionRunner.RequiredModelType`).
 */
const DECISION_MODEL_TYPE = 'Decision';

const VALID_AGENT_STATUSES: ReadonlySet<string> = new Set(['Active', 'Disabled', 'Pending']);
const VALID_INVOCATION_MODES: ReadonlySet<string> = new Set(['Any', 'Sub-Agent', 'Top-Level']);

/**
 * Architect Agent - Transforms technical design into validated AgentSpec JSON
 *
 * This agent creates AgentSpec objects from technical designs and validates them
 * before passing to the Builder Agent for persistence. It overrides validateSuccessNextStep
 * to ensure the generated AgentSpec is valid before proceeding.
 *
 * Key responsibilities:
 * - Transform design documents into AgentSpec format
 * - Validate required fields are present
 * - Verify action IDs exist in database
 * - Verify prompt IDs exist (if specified)
 * - Validate SubAgent structure
 * - Auto-correct minor issues (casing, missing optional fields)
 * - Force retry with detailed errors if validation fails
 */
@RegisterClass(BaseAgent, 'AgentArchitectAgent')
export class AgentArchitectAgent extends BaseAgent {

    /**
     * Applies payload changes if any are requested in the next step
     */
    protected applyPayloadChanges<P>(payload: P, nextStep: BaseAgentNextStep<P>): P {
        if (nextStep.payloadChangeRequest) {
            const pm = new PayloadManager();
            const result = pm.applyAgentChangeRequest<P>(payload, nextStep.payloadChangeRequest);
            return result.result || payload;
        }
        return payload;
    }

    protected override async validateSuccessNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended
    ): Promise<BaseAgentNextStep<P>> {
        // First call base validation
        const baseValidation = await super.validateSuccessNextStep(params, nextStep, currentPayload, agentRun, currentStep);
        if (baseValidation.step === 'Retry') {
            return baseValidation;
        }

        // Apply payload changes to get the spec that would be sent forward
        const payloadWithChanges = this.applyPayloadChanges<P>(currentPayload, nextStep);

        // The payload IS the AgentSpec
        const agentSpec = payloadWithChanges as AgentSpec;
        const priorPayload = currentPayload as Partial<AgentSpec> & { modificationPlan?: string };

        console.log('🏗️ Architect Agent: Validating AgentSpec:', agentSpec ? `Name="${agentSpec.Name}"` : 'agentSpec is null/undefined');

        // Validate the AgentSpec
        const validation = await this.validateAgentSpec(agentSpec, params);

        // Guard modification safety: never lose or mutate an existing persisted agent ID during edits
        if (priorPayload?.modificationPlan && priorPayload.ID && IsValidUUID(priorPayload.ID)) {
            if (!agentSpec?.ID || !UUIDsEqual(priorPayload.ID, agentSpec.ID)) {
                validation.errors.push(
                    `❌ Modification mode must preserve the existing AgentSpec.ID ("${priorPayload.ID}"). Got "${agentSpec?.ID ?? ''}".`
                );
            }
        }

        if (validation.errors.length > 0) {
            console.log('❌ Architect Agent: Validation failed with errors:', validation.errors);
            // Return retry with detailed error messages
            return {
                ...nextStep,
                step: 'Retry',
                retryInstructions: this.formatValidationErrors(validation.errors),
                newPayload: nextStep.newPayload
            };
        }

        // If spec was auto-corrected, update the payload with corrected spec
        if (validation.correctedSpec) {
            console.log('✓ Architect Agent: Auto-corrected AgentSpec, updating payload');
            return {
                ...nextStep,
                newPayload: validation.correctedSpec as P
            };
        }

        console.log('✅ Architect Agent: AgentSpec validation passed');
        return nextStep;
    }

    /**
     * Validates an AgentSpec object
     * Returns errors array and potentially a corrected spec
     */
    protected async validateAgentSpec(
        spec: AgentSpec,
        params: ExecuteAgentParams
    ): Promise<{ errors: string[]; correctedSpec?: AgentSpec }> {
        const errors: string[] = [];
        let corrected = false;

        // Check if spec exists
        if (!spec) {
            errors.push('❌ AgentSpec is null or undefined. Place all AgentSpec fields at the root payload level via payloadChangeRequest (newElements or updateElements).');
            return { errors };
        }

        const correctedSpec = { ...spec };

        // Deduplicate arrays to fix common LLM retry issues
        const dedupeResult = this.deduplicateAgentSpec(correctedSpec);
        if (dedupeResult.hadDuplicates) {
            corrected = true;
            console.log('✓ Auto-corrected: Removed duplicate entries from AgentSpec arrays');
        }

        // 1. Validate required fields
        if (!correctedSpec.Name || correctedSpec.Name.trim().length === 0) {
            errors.push('❌ AgentSpec.Name is required and cannot be empty');
        }

        if (!correctedSpec.StartingPayloadValidationMode) {
            // Auto-correct: add default
            correctedSpec.StartingPayloadValidationMode = 'Fail';
            corrected = true;
            console.log('✓ Auto-corrected: Added default StartingPayloadValidationMode = "Fail"');
        } else if (correctedSpec.StartingPayloadValidationMode !== 'Fail' && correctedSpec.StartingPayloadValidationMode !== 'Warn') {
            errors.push(`❌ StartingPayloadValidationMode must be either "Fail" or "Warn", got: "${correctedSpec.StartingPayloadValidationMode}"`);
        }

        // 2. Validate Actions (including Flow step ActionIDs and child sub-agent actions)
        const allActionRefs = this.collectAllActionRefs(correctedSpec);
        if (allActionRefs.length > 0) {
            const actionValidation = await this.validateActions(allActionRefs, params);
            if (actionValidation.errors.length > 0) {
                errors.push(...actionValidation.errors);
            }
        }

        // 3. Validate SubAgents if specified
        if (correctedSpec.SubAgents && correctedSpec.SubAgents.length > 0) {
            const subAgentValidation = this.validateSubAgents(correctedSpec.SubAgents);
            if (subAgentValidation.errors.length > 0) {
                errors.push(...subAgentValidation.errors);
            }
            if (subAgentValidation.corrected) {
                corrected = true;
            }
            const relatedIdValidation = await this.validateRelatedSubAgentIds(correctedSpec.SubAgents, params);
            if (relatedIdValidation.errors.length > 0) {
                errors.push(...relatedIdValidation.errors);
            }
        }

        // 4. Validate TypeID, CategoryID, DefaultArtifactTypeID, AgentTypePromptParams, and Status
        this.validateIdentifierFields(correctedSpec, errors);

        if (!correctedSpec.Status) {
            // Auto-correct: add default
            correctedSpec.Status = 'Active';
            corrected = true;
            console.log('✓ Auto-corrected: Added default Status = "Active"');
        } else if (!VALID_AGENT_STATUSES.has(correctedSpec.Status)) {
            // 'Disabled', not 'Inactive' — this validator used to accept a value the AIAgent CHECK
            // constraint rejects, so a spec it passed could still fail at save with no explanation.
            errors.push(`❌ Status must be "Active", "Disabled", or "Pending", got: "${correctedSpec.Status}"`);
        }

        // 5. Validate agent type-specific requirements
        const typeName = this.agentTypeName(correctedSpec.TypeID);
        const isLoopAgent = typeName.includes('Loop');
        const isFlowAgent = typeName.includes('Flow');

        if (isLoopAgent) {
            // Loop agents require at least one non-empty prompt
            if (!correctedSpec.Prompts || correctedSpec.Prompts.length === 0) {
                errors.push('❌ Loop agents require at least ONE prompt in the Prompts array');
            } else {
                correctedSpec.Prompts.forEach((p, idx) => {
                    const text = typeof p.PromptText === 'string' ? p.PromptText.trim() : '';
                    if (text.length === 0) {
                        errors.push(`❌ Loop agent prompt at index ${idx} must have non-empty PromptText`);
                    }
                });
            }
        }

        if (isFlowAgent) {
            // CRITICAL: Flow agents MUST have empty Prompts array (no agent-level prompts)
            if (correctedSpec.Prompts && correctedSpec.Prompts.length > 0) {
                errors.push('❌ Flow agents MUST have empty Prompts array. If LLM is needed, use a Prompt step OR a Loop sub-agent instead of agent-level prompts.');
            }

            // Flow agents require Steps and Paths
            if (!correctedSpec.Steps || correctedSpec.Steps.length === 0) {
                errors.push('❌ Flow agents require at least ONE step in the Steps array');
            }
            // Paths are technically optional (single-step flows), but validate if present
            if (correctedSpec.Steps && correctedSpec.Steps.length > 1) {
                if (!correctedSpec.Paths || correctedSpec.Paths.length === 0) {
                    errors.push('❌ Flow agents with multiple steps require at least ONE path in the Paths array');
                }
            }

            errors.push(...this.validateFlowSteps(correctedSpec));
        }

        // 6. Validate optional but important fields
        if (correctedSpec.FinalPayloadValidationMode &&
            !['Fail', 'Retry', 'Warn'].includes(correctedSpec.FinalPayloadValidationMode)) {
            errors.push(`❌ FinalPayloadValidationMode must be "Fail", "Retry", or "Warn", got: "${correctedSpec.FinalPayloadValidationMode}"`);
        }

        if (correctedSpec.InvocationMode && !VALID_INVOCATION_MODES.has(correctedSpec.InvocationMode)) {
            errors.push(`❌ InvocationMode must be "Any", "Sub-Agent", or "Top-Level", got: "${correctedSpec.InvocationMode}"`);
        }

        return {
            errors,
            correctedSpec: corrected ? correctedSpec : undefined
        };
    }

    /**
     * Validates that action IDs exist in the database
     */
    protected async validateActions(
        actions: AgentSpec['Actions'],
        params: ExecuteAgentParams
    ): Promise<{ errors: string[] }> {
        const errors: string[] = [];

        if (!actions || actions.length === 0) {
            return { errors };
        }

        try {
            const rv = RunView.FromMetadataProvider(params.provider);
            const actionIds = actions
                .map(a => a.ActionID)
                .filter(id => id && id.trim().length > 0);

            if (actionIds.length === 0) {
                errors.push('❌ All actions must have an ActionID');
                return { errors };
            }

            // Only UUIDs go into the filter; other values are reported below
            const uuidActionIds = actionIds.filter(id => IsValidUUID(id));
            let foundIds = new UUIDSet();
            if (uuidActionIds.length > 0) {
                const filter = uuidActionIds.map(id => `ID='${id}'`).join(' OR ');
                const result = await rv.RunView<MJActionEntity>({
                    EntityName: 'MJ: Actions',
                    ExtraFilter: filter,
                    ResultType: 'entity_object'
                }, params.contextUser);

                if (!result.Success) {
                    LogError(`Agent Architect: failed to validate actions: ${result.ErrorMessage}`);
                    errors.push('❌ Failed to validate actions. Please try again.');
                    return { errors };
                }
                foundIds = new UUIDSet(result.Results.map(a => a.ID));
            }

            // Check which actions weren't found
            for (const action of actions) {
                if (!action.ActionID) {
                    errors.push('❌ Action is missing ActionID field');
                    continue;
                }

                if (!IsValidUUID(action.ActionID)) {
                    errors.push(`❌ Action ID "${action.ActionID}" is not a valid UUID. Please use "Find Candidate Actions" or "List Actions" to get valid action IDs.`);
                    continue;
                }

                if (!foundIds.Has(action.ActionID)) {
                    errors.push(`❌ Action with ID "${action.ActionID}" not found in database. Please use "Find Candidate Actions" or "List Actions" to get valid action IDs.`);
                }
            }

        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            errors.push(`❌ Error validating actions: ${msg}`);
        }

        return { errors };
    }

    /**
     * Validates TypeID, optional UUID grounding fields, and AgentTypePromptParams JSON shape.
     * Actively rejects metadata `@lookup:` syntax in runtime payloads.
     */
    private validateIdentifierFields(spec: AgentSpec, errors: string[]): void {
        if (!spec.TypeID || spec.TypeID.trim().length === 0) {
            errors.push(
                `❌ TypeID is required and must be a real GUID: Loop="${LOOP_AGENT_TYPE_ID}" or Flow="${FLOW_AGENT_TYPE_ID}" (never "@lookup:" syntax).`
            );
        } else if (spec.TypeID.trim().startsWith('@lookup:')) {
            errors.push(
                `❌ TypeID "${spec.TypeID}" uses metadata "@lookup:" syntax, which is invalid at runtime. Use the actual GUID: Loop="${LOOP_AGENT_TYPE_ID}" or Flow="${FLOW_AGENT_TYPE_ID}".`
            );
        }

        this.validateOptionalGuid('CategoryID', spec.CategoryID, errors);
        this.validateOptionalGuid('DefaultArtifactTypeID', spec.DefaultArtifactTypeID, errors);
        this.validatePromptParams(spec.AgentTypePromptParams, errors);
    }

    private validateOptionalGuid(fieldName: string, value: string | undefined, errors: string[]): void {
        if (!value || value.trim().length === 0) return;
        const trimmed = value.trim();
        if (trimmed.startsWith('@lookup:')) {
            errors.push(`❌ ${fieldName} "${trimmed}" uses metadata "@lookup:" syntax. Provide an actual GUID from the loaded metadata data sources.`);
            return;
        }
        if (!IsValidUUID(trimmed)) {
            errors.push(`❌ ${fieldName} "${trimmed}" is not a valid UUID.`);
        }
    }

    private validatePromptParams(raw: AgentSpec['AgentTypePromptParams'], errors: string[]): void {
        if (raw === undefined || raw === null || typeof raw === 'object') return;
        try {
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                errors.push('❌ AgentTypePromptParams JSON string must parse to an object (e.g. {"enableBindingRequests": true}).');
            }
        } catch {
            errors.push('❌ AgentTypePromptParams is not valid JSON.');
        }
    }

    /**
     * Collects every ActionID referenced by the spec — top-level Actions, Flow step ActionIDs,
     * and child sub-agents recursively — so hallucinated action IDs cannot hide on Flow steps.
     */
    private collectAllActionRefs(spec: AgentSpec): AgentActionSpec[] {
        const refs: AgentActionSpec[] = [...(spec.Actions ?? [])];
        for (const step of spec.Steps ?? []) {
            if (step.ActionID && step.ActionID.trim().length > 0) {
                refs.push({ ActionID: step.ActionID, AgentActionID: '', Status: 'Active' });
            }
        }
        for (const sub of spec.SubAgents ?? []) {
            if (sub.Type === 'child' && sub.SubAgent) {
                refs.push(...this.collectAllActionRefs(sub.SubAgent));
            }
        }
        return refs;
    }

    /**
     * Verifies related sub-agent IDs are valid UUIDs (never `@lookup:` or invented strings)
     * and exist in `MJ: AI Agents` when a `contextUser` is available.
     */
    protected async validateRelatedSubAgentIds(
        subAgents: AgentSpec['SubAgents'],
        params: ExecuteAgentParams
    ): Promise<{ errors: string[] }> {
        const errors: string[] = [];
        const relatedIds = this.collectRelatedSubAgentIds(subAgents);
        if (relatedIds.length === 0) {
            return { errors };
        }

        const validUuids: string[] = [];
        for (const { label, id } of relatedIds) {
            if (id.startsWith('@lookup:')) {
                errors.push(`❌ Related SubAgent "${label}" has ID "${id}" using "@lookup:" syntax. Use the actual GUID from Find Candidate Agents.`);
            } else if (!IsValidUUID(id)) {
                errors.push(`❌ Related SubAgent "${label}" has invalid UUID "${id}". Use Find Candidate Agents to get a valid agent ID.`);
            } else {
                validUuids.push(id);
            }
        }

        if (validUuids.length === 0 || !params.contextUser) {
            return { errors };
        }

        try {
            const rv = RunView.FromMetadataProvider(params.provider);
            const filter = validUuids.map(id => `ID='${id}'`).join(' OR ');
            const result = await rv.RunView<Pick<MJAIAgentEntity, 'ID'>>({
                EntityName: 'MJ: AI Agents',
                Fields: ['ID'],
                ExtraFilter: filter,
                ResultType: 'simple'
            }, params.contextUser);

            if (!result.Success) {
                LogError(`Agent Architect: failed to validate related sub-agents: ${result.ErrorMessage}`);
                errors.push('❌ Failed to validate related sub-agents. Please try again.');
                return { errors };
            }

            const foundIds = new UUIDSet((result.Results ?? []).map(a => a.ID));
            for (const { label, id } of relatedIds) {
                if (IsValidUUID(id) && !foundIds.Has(id)) {
                    errors.push(`❌ Related SubAgent "${label}" with ID "${id}" was not found in MJ: AI Agents. Use Find Candidate Agents to select an existing agent.`);
                }
            }
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            errors.push(`❌ Error validating related sub-agents: ${msg}`);
        }

        return { errors };
    }

    private collectRelatedSubAgentIds(
        subAgents: AgentSpec['SubAgents']
    ): Array<{ label: string; id: string }> {
        const collected: Array<{ label: string; id: string }> = [];
        for (const sub of subAgents ?? []) {
            if (sub.Type === 'related' && sub.SubAgent?.ID && sub.SubAgent.ID.trim().length > 0) {
                collected.push({ label: sub.SubAgent.Name || 'unnamed', id: sub.SubAgent.ID.trim() });
            }
            if (sub.SubAgent?.SubAgents && sub.SubAgent.SubAgents.length > 0) {
                collected.push(...this.collectRelatedSubAgentIds(sub.SubAgent.SubAgents));
            }
        }
        return collected;
    }

    /**
     * Validates SubAgent structure recursively
     */
    protected validateSubAgents(
        subAgents: AgentSpec['SubAgents']
    ): { errors: string[]; corrected: boolean } {
        const errors: string[] = [];
        let corrected = false;

        if (!subAgents || subAgents.length === 0) {
            return { errors, corrected };
        }

        for (let i = 0; i < subAgents.length; i++) {
            const subAgent = subAgents[i];

            // Validate Type field
            if (!subAgent.Type) {
                errors.push(`❌ SubAgent at index ${i} is missing required "Type" field (must be "child" or "related")`);
                continue;
            }

            if (subAgent.Type !== 'child' && subAgent.Type !== 'related') {
                errors.push(`❌ SubAgent at index ${i} has invalid Type "${subAgent.Type}" (must be "child" or "related")`);
                continue;
            }

            // Validate SubAgent.SubAgent field
            if (!subAgent.SubAgent) {
                errors.push(`❌ SubAgent at index ${i} is missing required "SubAgent" field`);
                continue;
            }

            // SubAgent.ID can be empty string "" for NEW sub-agents (Builder creates them recursively)
            // Only validate that ID is not null/undefined
            if (subAgent.SubAgent.ID === null || subAgent.SubAgent.ID === undefined) {
                errors.push(`❌ SubAgent at index ${i} has null/undefined SubAgent.ID (use empty string "" for new sub-agents, or provide existing agent GUID)`);
            }

            // Validate SubAgent.SubAgent.Name
            if (!subAgent.SubAgent.Name || subAgent.SubAgent.Name.trim().length === 0) {
                errors.push(`❌ SubAgent at index ${i} is missing SubAgent.Name`);
            }

            // Validate TypeID ONLY for child sub-agents (related sub-agents use minimal spec without TypeID)
            if (subAgent.Type === 'child') {
                if (!subAgent.SubAgent.TypeID) {
                    errors.push(`❌ Child SubAgent[${i}] "${subAgent.SubAgent.Name}" is missing TypeID field`);
                } else {
                    // Validate Loop/Flow specific requirements for child sub-agents
                    const subAgentTypeName = this.agentTypeName(subAgent.SubAgent.TypeID);
                    const isLoopSubAgent = subAgentTypeName.includes('Loop');
                    const isFlowSubAgent = subAgentTypeName.includes('Flow');

                    if (isLoopSubAgent) {
                        // Loop sub-agents require at least one prompt
                        if (!subAgent.SubAgent.Prompts || subAgent.SubAgent.Prompts.length === 0) {
                            errors.push(`❌ Loop SubAgent[${i}] "${subAgent.SubAgent.Name}" requires at least ONE prompt in Prompts array`);
                        }
                    }

                    if (isFlowSubAgent) {
                        // Flow sub-agents MUST have empty Prompts array
                        if (subAgent.SubAgent.Prompts && subAgent.SubAgent.Prompts.length > 0) {
                            errors.push(`❌ Flow SubAgent[${i}] "${subAgent.SubAgent.Name}" MUST have empty Prompts array. Use Prompt steps or Loop sub-agents for LLM functionality.`);
                        }

                        // Flow sub-agents require Steps
                        if (!subAgent.SubAgent.Steps || subAgent.SubAgent.Steps.length === 0) {
                            errors.push(`❌ Flow SubAgent[${i}] "${subAgent.SubAgent.Name}" requires at least ONE step in Steps array`);
                        }

                        // A Flow child runs its steps exactly as a Flow agent does, so they get the same checks.
                        errors.push(...this.validateFlowSteps(subAgent.SubAgent).map(
                            err => `Flow SubAgent[${i}] "${subAgent.SubAgent.Name}" -> ${err}`
                        ));
                    }
                }
            } else if (subAgent.Type === 'related') {
                // Related sub-agents should NOT have TypeID, Actions, SubAgents, or Prompts
                // Warn if they do (don't fail, just inform)
                if (subAgent.SubAgent.TypeID) {
                    console.log(`⚠️ Warning: Related SubAgent[${i}] "${subAgent.SubAgent.Name}" has TypeID field. Related sub-agents use minimal spec (ID, Name, StartingPayloadValidationMode, Status only).`);
                }
                if (subAgent.SubAgent.Actions && subAgent.SubAgent.Actions.length > 0) {
                    console.log(`⚠️ Warning: Related SubAgent[${i}] "${subAgent.SubAgent.Name}" has Actions field. Related sub-agents use minimal spec.`);
                }
                if (subAgent.SubAgent.SubAgents && subAgent.SubAgent.SubAgents.length > 0) {
                    console.log(`⚠️ Warning: Related SubAgent[${i}] "${subAgent.SubAgent.Name}" has SubAgents field. Related sub-agents use minimal spec.`);
                }
                if (subAgent.SubAgent.Prompts && subAgent.SubAgent.Prompts.length > 0) {
                    console.log(`⚠️ Warning: Related SubAgent[${i}] "${subAgent.SubAgent.Name}" has Prompts field. Related sub-agents use minimal spec.`);
                }
            }

            // Auto-correct: Add default StartingPayloadValidationMode if missing
            if (!subAgent.SubAgent.StartingPayloadValidationMode) {
                subAgent.SubAgent.StartingPayloadValidationMode = 'Fail';
                corrected = true;
                console.log(`✓ Auto-corrected: Added SubAgent[${i}].SubAgent.StartingPayloadValidationMode = "Fail"`);
            }

            // Auto-correct: Add default Status if missing
            if (!subAgent.SubAgent.Status) {
                subAgent.SubAgent.Status = 'Active';
                corrected = true;
                console.log(`✓ Auto-corrected: Added SubAgent[${i}].SubAgent.Status = "Active"`);
            }

            // Validate related-specific fields
            if (subAgent.Type === 'related') {
                // AgentRelationshipID can be empty for new relationships, it will be created on save

                // IMPORTANT: Related agents REQUIRE existing agent ID
                if (!subAgent.SubAgent.ID || subAgent.SubAgent.ID === '') {
                    errors.push(`❌ Related SubAgent[${i}] "${subAgent.SubAgent.Name}" must have existing agent ID. Use Find Candidate Agents to get the ID.`);
                }

                // IMPORTANT: Related agents REQUIRE mapping fields
                if (!subAgent.SubAgentInputMapping && !subAgent.SubAgentOutputMapping) {
                    errors.push(`❌ Related SubAgent[${i}] "${subAgent.SubAgent.Name}" must have at least SubAgentInputMapping or SubAgentOutputMapping`);
                }
            }

            // Recursively validate nested sub-agents
            if (subAgent.SubAgent.SubAgents && subAgent.SubAgent.SubAgents.length > 0) {
                const nestedValidation = this.validateSubAgents(subAgent.SubAgent.SubAgents);
                if (nestedValidation.errors.length > 0) {
                    // Prefix nested errors with parent context
                    const prefixedErrors = nestedValidation.errors.map(
                        err => `SubAgent[${i}] "${subAgent.SubAgent.Name}" -> ${err}`
                    );
                    errors.push(...prefixedErrors);
                }
                if (nestedValidation.corrected) {
                    corrected = true;
                }
            }
        }

        return { errors, corrected };
    }

    /**
     * Every problem with a Flow agent's steps and paths: a starting step, each step on its own, and
     * then the flow as the runtime compiles and validates it ({@link ValidateFlowGraph}). Used for the
     * agent itself and for each Flow child sub-agent, which runs its steps the same way.
     */
    private validateFlowSteps(spec: Pick<AgentSpec, 'Name' | 'Steps' | 'Paths'>): string[] {
        const steps = spec.Steps ?? [];
        if (steps.length === 0) {
            return [];
        }
        const stepErrors = steps.flatMap((step, i) => this.validateFlowStep(step, i));
        if (!steps.some(step => step.StartingStep === true)) {
            // The compiler would refuse the flow for this alone, so there is nothing more to learn from it.
            return ['❌ Flow agents require at least ONE step with StartingStep: true', ...stepErrors];
        }
        return [...stepErrors, ...ValidateFlowGraph(steps, spec.Paths ?? [], spec.Name)];
    }

    /** The checks one step gets on its own, by type. */
    private validateFlowStep(step: AgentStep, index: number): string[] {
        switch (step.StepType) {
            case 'Action':
                return this.validateActionStep(step, index);
            case 'Prompt':
                return this.validatePromptStep(step, index);
            case 'ForEach':
            case 'While':
                // A loop is a wrapper, not a leaf: LoopBodyType names which of Action/Prompt/Sub-Agent
                // runs each pass, and Configuration carries the bounds. A loop missing either saves
                // cleanly and then iterates over nothing, which looks like the agent doing no work
                // rather than like a malformed step.
                return ValidateLoopStep(step, index);
            case 'Decision':
                return this.validateDecisionPrompt(step, index);
            default:
                // A Sub-Agent step's SubAgentID may be empty for a sub-agent this spec creates.
                return [];
        }
    }

    /** An Action step needs its action, and any mapping written as text must be JSON. */
    private validateActionStep(step: AgentStep, index: number): string[] {
        const errors: string[] = [];
        if (!step.ActionID) {
            errors.push(`❌ Action step "${step.Name}" (index ${index}) must have ActionID field`);
        }
        for (const [field, mapping] of [['ActionInputMapping', step.ActionInputMapping], ['ActionOutputMapping', step.ActionOutputMapping]] as const) {
            // An object is valid as it is, and is stringified when saved.
            if (typeof mapping !== 'string' || !mapping) continue;
            try {
                JSON.parse(mapping);
            } catch (e) {
                errors.push(`❌ Step "${step.Name}" (index ${index}) has invalid ${field} JSON: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return errors;
    }

    /** A Prompt step names an existing prompt, or writes one inline as PromptText for the Builder to create. */
    private validatePromptStep(step: AgentStep, index: number): string[] {
        if (step.PromptID) {
            return [];
        }
        // PromptName and PromptDescription are recommended but not required
        if (!step.PromptName) {
            console.log(`⚠️ Warning: Prompt step "${step.Name}" (index ${index}) is missing PromptName (will default to "[Step Name] Prompt")`);
        }
        return step.PromptText?.trim()
            ? []
            : [`❌ Prompt step "${step.Name}" (index ${index}) has empty PromptID but missing PromptText. For inline prompt creation, PromptText is required.`];
    }

    /**
     * A Decision step's `PromptID`, when it sets one, must be a prompt that can run a decision. Empty
     * means the Default Decision prompt.
     *
     * The runtime runs the step's prompt on Decision-type models only, and refuses a prompt whose model
     * type is set to anything else; it finds that out only when the step runs. A prompt with no model
     * type takes the runner's, so it is not refused here.
     */
    private validateDecisionPrompt(step: AgentStep, index: number): string[] {
        if (!step.PromptID) {
            return [];
        }
        const where = `Decision step "${step.Name}" (index ${index})`;
        const prompt = AIEngine.Instance.Prompts.find(p => UUIDsEqual(p.ID, step.PromptID));
        if (!prompt) {
            return [`❌ ${where} has PromptID "${step.PromptID}", which is not a prompt. Leave PromptID empty to use the Default Decision prompt.`];
        }
        const decisionType = AIEngine.Instance.ModelTypes.find(t => t.Name.trim().toLowerCase() === DECISION_MODEL_TYPE.toLowerCase());
        if (!prompt.AIModelTypeID || !decisionType || UUIDsEqual(prompt.AIModelTypeID, decisionType.ID)) {
            return [];
        }
        const typeName = AIEngine.Instance.ModelTypes.find(t => UUIDsEqual(t.ID, prompt.AIModelTypeID))?.Name ?? prompt.AIModelTypeID;
        return [`❌ ${where} uses the prompt "${prompt.Name}", whose model type is "${typeName}". A Decision step's prompt must run on ${DECISION_MODEL_TYPE} models. Leave PromptID empty to use the Default Decision prompt.`];
    }

    /**
     * Deduplicates arrays in AgentSpec to fix common LLM retry issues
     * Modifies spec in place and returns whether duplicates were found
     */
    protected deduplicateAgentSpec(spec: AgentSpec): { hadDuplicates: boolean } {
        let hadDuplicates = false;

        // Deduplicate Actions by ActionID
        if (spec.Actions && spec.Actions.length > 0) {
            const uniqueActions = new Map<string, typeof spec.Actions[0]>();
            for (const action of spec.Actions) {
                if (action.ActionID && !uniqueActions.has(action.ActionID)) {
                    uniqueActions.set(action.ActionID, action);
                }
            }
            if (uniqueActions.size < spec.Actions.length) {
                hadDuplicates = true;
                console.log(`🔧 Deduplicating Actions: ${spec.Actions.length} → ${uniqueActions.size}`);
                spec.Actions = Array.from(uniqueActions.values());
            }
        }

        // Deduplicate PayloadDownstreamPaths
        if (spec.PayloadDownstreamPaths && spec.PayloadDownstreamPaths.length > 0) {
            const uniquePaths = Array.from(new Set(spec.PayloadDownstreamPaths));
            if (uniquePaths.length < spec.PayloadDownstreamPaths.length) {
                hadDuplicates = true;
                console.log(`🔧 Deduplicating PayloadDownstreamPaths: ${spec.PayloadDownstreamPaths.length} → ${uniquePaths.length}`);
                spec.PayloadDownstreamPaths = uniquePaths;
            }
        }

        // Deduplicate PayloadUpstreamPaths
        if (spec.PayloadUpstreamPaths && spec.PayloadUpstreamPaths.length > 0) {
            const uniquePaths = Array.from(new Set(spec.PayloadUpstreamPaths));
            if (uniquePaths.length < spec.PayloadUpstreamPaths.length) {
                hadDuplicates = true;
                console.log(`🔧 Deduplicating PayloadUpstreamPaths: ${spec.PayloadUpstreamPaths.length} → ${uniquePaths.length}`);
                spec.PayloadUpstreamPaths = uniquePaths;
            }
        }

        // Deduplicate SubAgents by SubAgent.ID (for related) or SubAgent.Name (for child)
        if (spec.SubAgents && spec.SubAgents.length > 0) {
            const uniqueSubAgents = new Map<string, typeof spec.SubAgents[0]>();
            for (const subAgent of spec.SubAgents) {
                // Use ID for related agents, Name for child agents as key
                const key = subAgent.Type === 'related' && subAgent.SubAgent.ID
                    ? subAgent.SubAgent.ID
                    : subAgent.SubAgent.Name;
                if (key && !uniqueSubAgents.has(key)) {
                    uniqueSubAgents.set(key, subAgent);

                    // Recursively deduplicate nested sub-agents
                    if (subAgent.SubAgent.SubAgents && subAgent.SubAgent.SubAgents.length > 0) {
                        const nestedResult = this.deduplicateAgentSpec(subAgent.SubAgent as AgentSpec);
                        if (nestedResult.hadDuplicates) {
                            hadDuplicates = true;
                        }
                    }

                    // SubAgentContextPaths is Record<string, string>, no need to deduplicate
                    // (object keys are already unique by definition)
                }
            }
            if (uniqueSubAgents.size < spec.SubAgents.length) {
                hadDuplicates = true;
                console.log(`🔧 Deduplicating SubAgents: ${spec.SubAgents.length} → ${uniqueSubAgents.size}`);
                spec.SubAgents = Array.from(uniqueSubAgents.values());
            }
        }

        // Deduplicate Prompts by PromptID (if set) or PromptText hash
        if (spec.Prompts && spec.Prompts.length > 0) {
            const uniquePrompts = new Map<string, typeof spec.Prompts[0]>();
            for (const prompt of spec.Prompts) {
                const key = prompt.PromptID || this.hashString(prompt.PromptText || '');
                if (key && !uniquePrompts.has(key)) {
                    uniquePrompts.set(key, prompt);
                }
            }
            if (uniquePrompts.size < spec.Prompts.length) {
                hadDuplicates = true;
                console.log(`🔧 Deduplicating Prompts: ${spec.Prompts.length} → ${uniquePrompts.size}`);
                spec.Prompts = Array.from(uniquePrompts.values());
            }
        }

        // Deduplicate Steps (for Flow agents) by Name
        if (spec.Steps && spec.Steps.length > 0) {
            const uniqueSteps = new Map<string, typeof spec.Steps[0]>();
            for (const step of spec.Steps) {
                if (step.Name && !uniqueSteps.has(step.Name)) {
                    uniqueSteps.set(step.Name, step);
                }
            }
            if (uniqueSteps.size < spec.Steps.length) {
                hadDuplicates = true;
                console.log(`🔧 Deduplicating Steps: ${spec.Steps.length} → ${uniqueSteps.size}`);
                spec.Steps = Array.from(uniqueSteps.values());
            }
        }

        // Deduplicate Paths (for Flow agents) by OriginStepID + DestinationStepID
        if (spec.Paths && spec.Paths.length > 0) {
            const uniquePaths = new Map<string, typeof spec.Paths[0]>();
            for (const path of spec.Paths) {
                const key = `${path.OriginStepID}→${path.DestinationStepID}`;
                if (!uniquePaths.has(key)) {
                    uniquePaths.set(key, path);
                }
            }
            if (uniquePaths.size < spec.Paths.length) {
                hadDuplicates = true;
                console.log(`🔧 Deduplicating Paths: ${spec.Paths.length} → ${uniquePaths.size}`);
                spec.Paths = Array.from(uniquePaths.values());
            }
        }

        return { hadDuplicates };
    }

    /**
     * The agent type's name for a spec's `TypeID`. The Architect's template has the model write the
     * type's ID (a GUID), which never contains 'Loop' or 'Flow', so the ID is resolved through
     * AIEngine's agent types. Anything that is not a known type's ID (an older spec that wrote the
     * name) is returned as written.
     */
    private agentTypeName(typeID: string | undefined): string {
        if (!typeID) return '';
        const type = AIEngine.Instance.AgentTypes.find(t => UUIDsEqual(t.ID, typeID));
        return type?.Name ?? typeID;
    }

    /**
     * Simple hash function for string deduplication
     */
    protected hashString(str: string): string {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash; // Convert to 32-bit integer
        }
        return hash.toString();
    }

    /**
     * Formats validation errors into a clear, actionable message
     */
    protected formatValidationErrors(errors: string[]): string {
        if (errors.length === 0) {
            return '';
        }

        const header = '## AgentSpec Validation Errors\n\nThe generated AgentSpec has the following issues that must be fixed:\n\n';
        const errorList = errors.map((err, idx) => `${idx + 1}. ${err}`).join('\n');
        const footer = '\n\n**Please fix these issues and regenerate the AgentSpec.**';

        return header + errorList + footer;
    }
}
