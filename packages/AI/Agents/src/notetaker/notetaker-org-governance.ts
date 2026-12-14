import { type IMetadataProvider, type UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { InstanceConfigEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { NotetakerPolicyError } from './notetaker-types';

/** Stable `MJ: Applications.ID` of the Notetaker application. */
export const NOTETAKER_APPLICATION_ID = '45869FB3-9BB8-475A-803B-E9F4510CF150';

/** `MJ: Instance Configurations` key governing Notetaker availability org-wide (default `true`). */
export const NOTETAKER_ENABLED_CONFIG_KEY = 'Notetaker.Enabled';

/** `MJ: Instance Configurations` key governing Live Call Agent inside Notetaker org-wide (fail-closed default `false`). */
export const NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY = 'Notetaker.LiveCallAgent.Enabled';

async function resolveInstanceConfigEngine(
    provider: IMetadataProvider | null | undefined,
    contextUser?: UserInfo | null,
): Promise<InstanceConfigEngine | null> {
    const engine =
        provider && typeof InstanceConfigEngine.GetProviderInstance === 'function'
            ? (InstanceConfigEngine.GetProviderInstance<InstanceConfigEngine>(
                  provider,
                  InstanceConfigEngine,
              ) as InstanceConfigEngine)
            : InstanceConfigEngine.Instance;
    if (!engine) {
        return null;
    }
    if (!engine.Loaded && typeof engine.Config === 'function' && provider) {
        let lookupUser: UserInfo | undefined = contextUser ?? undefined;
        try {
            lookupUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? lookupUser;
        } catch {
            // Fall back to caller contextUser when system user lookup is unavailable (e.g. unit test mocks)
        }
        try {
            await engine.Config(false, lookupUser, provider);
        } catch {
            // Non-fatal: callers still evaluate GetBoolean with the flag's fail-closed/default policy
        }
    }
    return engine;
}

/**
 * Returns `true` when the supplied `applicationId` targets the Notetaker Explorer application.
 */
export function IsNotetakerLiveCallAgentMintTarget(applicationId: string | null | undefined): boolean {
    if (!applicationId || typeof applicationId !== 'string') {
        return false;
    }
    return UUIDsEqual(applicationId.trim(), NOTETAKER_APPLICATION_ID);
}

/**
 * Reads the org-level `Notetaker.Enabled` setting from `InstanceConfigEngine` (default `true` when unset).
 */
export async function IsNotetakerEnabledByOrg(
    provider: IMetadataProvider | null | undefined,
    contextUser?: UserInfo | null,
): Promise<boolean> {
    const engine = await resolveInstanceConfigEngine(provider, contextUser);
    if (!engine || typeof engine.GetBoolean !== 'function') {
        return true;
    }
    return engine.GetBoolean(NOTETAKER_ENABLED_CONFIG_KEY, true);
}

/**
 * Reads the org-level `Notetaker.LiveCallAgent.Enabled` opt-in setting from `InstanceConfigEngine`.
 * Strictly fail-closed (`false` default) when unset or when the engine is unavailable.
 */
export async function IsNotetakerLiveCallAgentEnabledByOrg(
    provider: IMetadataProvider | null | undefined,
    contextUser?: UserInfo | null,
): Promise<boolean> {
    const engine = await resolveInstanceConfigEngine(provider, contextUser);
    if (!engine || typeof engine.GetBoolean !== 'function') {
        return false;
    }
    return engine.GetBoolean(NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY, false);
}

/**
 * Throws `NotetakerPolicyError('DISABLED_BY_ORG', ...)` when `Notetaker.Enabled === false`.
 */
export async function AssertNotetakerEnabledByOrg(
    provider: IMetadataProvider | null | undefined,
    contextUser?: UserInfo | null,
): Promise<void> {
    if (!(await IsNotetakerEnabledByOrg(provider, contextUser))) {
        throw new NotetakerPolicyError('DISABLED_BY_ORG', 'Notetaker is disabled for this organization.');
    }
}

/**
 * Throws `NotetakerPolicyError('DISABLED_BY_ORG', ...)` when `Notetaker.Enabled === false`
 * or `Notetaker.LiveCallAgent.Enabled === false` (fail-closed default).
 */
export async function AssertNotetakerLiveCallAgentEnabledByOrg(
    provider: IMetadataProvider | null | undefined,
    contextUser?: UserInfo | null,
): Promise<void> {
    await AssertNotetakerEnabledByOrg(provider, contextUser);
    if (!(await IsNotetakerLiveCallAgentEnabledByOrg(provider, contextUser))) {
        throw new NotetakerPolicyError('DISABLED_BY_ORG', 'Live Call Agent is disabled for this organization.');
    }
}
