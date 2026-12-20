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
 * Every field of `step` the caller may read, as the API returns it: fields the caller may not
 * read are left out, and encrypted fields not cleared for API decryption carry the sentinel.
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

    const denied = entity.GetDeniedReadFields(user);
    for (const key of Object.keys(data)) {
        if (denied.has(key.trim().toLowerCase())) {
            delete data[key];
        }
    }

    for (const field of entity.EncryptedFields) {
        if (field.AllowDecryptInAPI || data[field.Name] == null) {
            continue;
        }
        data[field.Name] = ENCRYPTED_SENTINEL;
    }
    return data;
}
