import { WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';

/**
 * The system user of the provider's connection. Telemetry rows are read and written only as this
 * user. Throws when the server has no system user.
 */
export async function ResolveTelemetrySystemUser(provider: IMetadataProvider): Promise<UserInfo> {
    const user = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!user) throw new Error('Telemetry rows are read and written only as the system user, and this server has no system user.');
    return user;
}
