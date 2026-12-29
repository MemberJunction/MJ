import { LogError, LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EntityActionEngineServer } from '@memberjunction/actions';

/**
 * Loads the entity-action engine before the server takes requests.
 *
 * Every entity save asks this engine which actions to run, and the first save of a process loads
 * it when it is not loaded yet. That load runs through the shared provider's pool while the save's
 * own transaction holds a second connection. A burst of transactional saves on a fresh process (a
 * wave of invite redemptions right after a restart) can then hold every pool connection while each
 * waits for one more, stalling until requests time out. Loading the engine here, once, before the
 * first request, takes that load off the save path.
 *
 * A failure is logged and does not stop startup: the first save loads the engine as before.
 *
 * @param systemUser - the identity the engine loads as; nothing is loaded without one.
 * @param provider - the server's own provider, so the engine binds to it rather than a request's.
 */
export async function LoadEntityActionEngineAtStartup(systemUser: UserInfo | undefined, provider: IMetadataProvider): Promise<void> {
  if (!systemUser) {
    LogError('[Startup] No system user; the entity-action engine will load on the first entity save instead.');
    return;
  }
  const engine = EntityActionEngineServer.Instance;
  try {
    await engine.Config(false, systemUser, provider);
    LogStatus(`[Startup] Entity-action engine loaded (${engine.EntityActions.length} entity actions).`);
  } catch (e) {
    LogError(`[Startup] Could not load the entity-action engine; the first entity save loads it instead: ${e instanceof Error ? e.message : String(e)}`);
  }
}
