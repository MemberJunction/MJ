import { describe, expect, it } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { AuthorizeTelemetryConsent } from '../operations/telemetry-auth';

const NO_AUTHORIZATIONS = { Authorizations: [] } as unknown as IMetadataProvider;

describe('AuthorizeTelemetryConsent', () => {
    it('refuses a call with no user', () => {
        expect(AuthorizeTelemetryConsent(undefined, NO_AUTHORIZATIONS)).toBe(false);
    });
    it('allows an Owner user', () => {
        expect(AuthorizeTelemetryConsent({ IsActive: true, Type: 'Owner' } as UserInfo, NO_AUTHORIZATIONS)).toBe(true);
    });
    it('refuses a user without the authorization', () => {
        expect(AuthorizeTelemetryConsent({ IsActive: true, Type: 'User', UserRoles: [] } as unknown as UserInfo, NO_AUTHORIZATIONS)).toBe(false);
    });
    it('refuses an inactive Owner', () => {
        expect(AuthorizeTelemetryConsent({ IsActive: false, Type: 'Owner' } as UserInfo, NO_AUTHORIZATIONS)).toBe(false);
    });
});
