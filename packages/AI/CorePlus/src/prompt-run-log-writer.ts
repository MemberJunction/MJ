import { IMetadataProvider, Metadata, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type { MJAIPromptRunEntityExtended } from './MJAIPromptRunEntityExtended';

/**
 * Returns an `MJ: AI Prompt Runs` entity object for **writing a prompt-run log row** that the caller
 * creates (and then updates through the same object). Every server-side creator of prompt runs gets
 * its entity here.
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
 * read filter applies. Never use it to load a run by an ID a caller supplied: that load must run as
 * the caller, so entity permissions and RLS still refuse a run the caller does not own. The object returned holds every column (it is built as the system user);
 * `MJ: AI Prompt Runs` has no field-level security today, but never hand this object's values to
 * a user without projecting them for that user.
 *
 * @param provider The provider that will write the row. Required: a global fallback could write
 *   through another connection than the caller's. A `Metadata` wrapper is unwrapped to the provider
 *   it delegates to.
 * @param contextUser The user the prompt runs for, used when no system user is available.
 */
export async function GetPromptRunLogEntityObject(
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined
): Promise<MJAIPromptRunEntityExtended> {
    if (!provider) {
        throw new Error('GetPromptRunLogEntityObject: a provider is required to write an AI Prompt Run.');
    }
    const writer = resolveWritingProvider(provider);
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(writer);
    return writer.GetEntityObject<MJAIPromptRunEntityExtended>('MJ: AI Prompt Runs', systemUser ?? contextUser);
}

/**
 * Unwraps a `Metadata` facade to the provider it delegates to. `AIPromptRunner` (and every runner
 * built without an explicit `Provider`) hands on `new Metadata()`, and the system-user source
 * answers only for a database provider, so the wrapper would silently fall back to the restricted
 * user and bring MJ#7634 back for parallel-child and judge runs. A `Metadata` instance always
 * delegates to the global provider, so unwrapping it writes through the same connection.
 */
function resolveWritingProvider(provider: IMetadataProvider): IMetadataProvider {
    return provider instanceof Metadata ? Metadata.Provider : provider; // global-provider-ok: a Metadata wrapper already delegates to this same global provider
}
