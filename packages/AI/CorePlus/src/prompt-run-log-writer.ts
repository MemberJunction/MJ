import { IMetadataProvider, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type { MJAIPromptRunEntityExtended } from './MJAIPromptRunEntityExtended';

/**
 * Returns an `MJ: AI Prompt Runs` entity object for **writing a prompt-run log row**: creating a
 * run, or loading one to update it. Every server-side writer of prompt runs gets its entity here.
 *
 * **Why the system user.** A prompt run is the platform's own execution log, not a record the
 * user authors. Row-level security lets UI, Developer and Integration users read only the prompt
 * runs that are steps of their own agent runs, and keeps standalone runs hidden from them (D50).
 * Their create filter still accepts a row with their own `UserID`, so a save made as one of those
 * users inserts the row, cannot read it back, and fails with "no rows returned"; a retry then hits
 * the primary key, and every later update finds nothing (MJ#7634). An agent's prompt run is exposed
 * to the same failure until the step that links it is saved. Written as the system user, the save
 * reads its row back on every path, and what each user may *read* is unchanged.
 *
 * Attribution is not lost: callers still set `UserID` (see `ResolvePromptRunUserID`) to the user
 * who ran the prompt, and RLS reads that column.
 *
 * **When there is no system user** (a browser, or a provider with no database behind it) the
 * context user is used, which is the behavior from before this function existed.
 *
 * Use this only to write prompt runs. To show a prompt run to a user, load it as that user, so the
 * read filter applies. The object returned holds every column (it is built as the system user);
 * `MJ: AI Prompt Runs` has no field-level security today, but never hand this object's values to
 * a user without projecting them for that user.
 *
 * @param provider The provider that will write the row. Required: a global fallback could write
 *   through another connection than the caller's.
 * @param contextUser The user the prompt runs for, used when no system user is available.
 */
export async function GetPromptRunLogEntityObject(
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined
): Promise<MJAIPromptRunEntityExtended> {
    if (!provider) {
        throw new Error('GetPromptRunLogEntityObject: a provider is required to write an AI Prompt Run.');
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    return provider.GetEntityObject<MJAIPromptRunEntityExtended>('MJ: AI Prompt Runs', systemUser ?? contextUser);
}
