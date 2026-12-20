/**
 * Builds the data the `Get_Agent_Run_Step_Full_Data` tool returns for one agent run step.
 */
import { EntityInfo, UserInfo } from "@memberjunction/core";
import { ENCRYPTED_SENTINEL } from "@memberjunction/global";

/** What the export reads from a step: its entity metadata and its field values. */
export type AgentRunStepSource = {
    EntityInfo: EntityInfo;
    GetAll(): Record<string, unknown>;
};

/**
 * Every field of `step` as the API returns it: encrypted fields not cleared for API decryption
 * carry the sentinel.
 *
 * @param step - The step to export
 * @param user - The caller the export is for
 */
export function BuildAgentRunStepExportData(step: AgentRunStepSource, user: UserInfo): Record<string, unknown> {
    if (!step?.EntityInfo || !user) {
        throw new Error('BuildAgentRunStepExportData requires a step with entity metadata and a user');
    }
    const entity = step.EntityInfo;
    const data: Record<string, unknown> = { ...step.GetAll() };

    for (const field of entity.EncryptedFields) {
        if (field.AllowDecryptInAPI || data[field.Name] == null) {
            continue;
        }
        data[field.Name] = ENCRYPTED_SENTINEL;
    }
    return data;
}
