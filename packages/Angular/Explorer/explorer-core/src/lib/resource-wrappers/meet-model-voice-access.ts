import type { IMetadataProvider } from '@memberjunction/core';
import { GraphQLDataProvider, GraphQLLiveKitClient, type RealtimeModelVoices } from '@memberjunction/graphql-dataprovider';
import { REALTIME_ADVANCED_SESSION_CONTROLS, UserHoldsAuthorization } from '@memberjunction/ng-conversations';

/**
 * Whether the signed-in user holds `Realtime: Advanced Session Controls` (may always pick a Realtime model). Matches
 * `RealtimeAgentPickerComponent`: when the cached user lacks it, refreshes the current user once (the role may have
 * been granted after the client cached its metadata) and checks again. Never throws.
 */
export async function ResolveCanPickRealtimeModel(provider: IMetadataProvider | null | undefined): Promise<boolean> {
  if (UserHoldsAuthorization(provider?.CurrentUser, REALTIME_ADVANCED_SESSION_CONTROLS, provider)) {
    return true;
  }
  if (!provider?.RefreshCurrentUser) {
    return false;
  }
  try {
    const refreshed = await provider.RefreshCurrentUser();
    return refreshed ? UserHoldsAuthorization(refreshed, REALTIME_ADVANCED_SESSION_CONTROLS, provider) : false;
  } catch (e) {
    console.warn('[Meet] Failed to refresh CurrentUser for the realtime authorization check:', e);
    return false;
  }
}

/**
 * The active Realtime models and their voices, for every Meet user's voice picker. Best-effort: resolves to `[]` on
 * failure, which simply hides the pickers.
 */
export async function LoadMeetRealtimeModels(provider: IMetadataProvider | null | undefined): Promise<RealtimeModelVoices[]> {
  try {
    const client = new GraphQLLiveKitClient((provider ?? GraphQLDataProvider.Instance) as GraphQLDataProvider);
    return await client.GetRealtimeModelVoices();
  } catch {
    return [];
  }
}
