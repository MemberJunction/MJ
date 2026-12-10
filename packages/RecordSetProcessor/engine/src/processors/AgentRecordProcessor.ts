/**
 * @fileoverview Processor that runs an Agent (top-level, ExposeAsAction) over each record. The
 * record is mapped into the agent's `data` via the generic value-mapping resolver (`InputMapping`),
 * and the agent's structured output payload becomes the record result; the AI Agent Run is captured
 * for tracing.
 * @module @memberjunction/record-set-processor
 */

import { UUIDsEqual, resolveValueMapping } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentRunner } from '@memberjunction/ai-agents';
import {
    IRecordProcessor,
    RecordProcessorContext,
    RecordRef,
    RecordResult,
} from '@memberjunction/record-set-processor-base';

/** Runs an Agent for each record, mapping the record into the agent's input data. */
export class AgentRecordProcessor implements IRecordProcessor {
    /**
     * @param agentID - ID of the Agent to run (must be top-level + `ExposeAsAction`).
     * @param inputMapping - Optional mapping config resolved against `{ record, recordId, entityId }`
     *   to build the agent's `data`. When omitted, the whole record is passed as `data`.
     * @param defaultData - Optional process-level default keys (for example `PrimaryScopeEntityName` and
     *   `PrimaryScopeRecordID`) merged underneath mapped/default per-record `data`. Explicit keys from
     *   `inputMapping` override `defaultData`.
     */
    constructor(
        private readonly agentID: string,
        private readonly inputMapping?: Record<string, string>,
        private readonly defaultData?: Record<string, unknown>,
    ) {}

    /** Builds the agent `data` payload from the record + optional input mapping and process-level defaults. */
    public static BuildData(
        inputMapping: Record<string, string> | undefined,
        record: RecordRef,
        defaultData?: Record<string, unknown>,
    ): Record<string, unknown> {
        const mapped = !inputMapping
            ? { record: record.Record ?? {}, recordId: record.RecordID, entityId: record.EntityID }
            : resolveValueMapping<Record<string, unknown>>(inputMapping, {
                record: record.Record ?? {},
                recordId: record.RecordID,
                entityId: record.EntityID,
            });
        return defaultData ? { ...defaultData, ...mapped } : mapped;
    }

    /** @deprecated Use {@link BuildData}. */
    public static buildData(
        inputMapping: Record<string, string> | undefined,
        record: RecordRef,
        defaultData?: Record<string, unknown>,
    ): Record<string, unknown> {
        return this.BuildData(inputMapping, record, defaultData);
    }

    public async ProcessRecord(record: RecordRef, context: RecordProcessorContext): Promise<RecordResult> {
        await AIEngine.Instance.Config(false, context.ContextUser);
        const agent = AIEngine.Instance.Agents.find((a) => UUIDsEqual(a.ID, this.agentID));
        if (!agent) {
            return { Status: 'Failed', ErrorMessage: `Agent '${this.agentID}' not found` };
        }

        const runner = new AgentRunner();
        const result = await runner.RunAgent({
            agent,
            conversationMessages: [],
            contextUser: context.ContextUser,
            data: AgentRecordProcessor.BuildData(this.inputMapping, record, this.defaultData),
            // `data` is built on the server from the Record Process's admin-configured input mapping, so its reserved
            // keys (a per-record tenant mapped into PrimaryScopeRecordID, say) are honoured rather than stripped.
            TrustReservedRunData: true,
        });

        return {
            Status: result.success ? 'Succeeded' : 'Failed',
            ResultPayload: result.payload,
            ErrorMessage: result.success ? undefined : (result.agentRun?.ErrorMessage ?? 'Agent failed'),
            AIAgentRunID: result.agentRun?.ID,
        };
    }
}
