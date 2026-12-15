import { describe, expect, it } from 'vitest';
import { ResolveConnectorVersion, ResolvePackageVersion } from '../ConnectorVersion';

describe('ResolvePackageVersion', () => {
    it('reads the version of an installed package', () => {
        expect(ResolvePackageVersion('vitest')).toMatch(/^\d+\.\d+\.\d+/);
    });
    it('gives null for a package that is not installed', () => {
        expect(ResolvePackageVersion('@memberjunction/no-such-package-xyz')).toBeNull();
    });
});

describe('ResolveConnectorVersion', () => {
    it('uses the MJ version for a connector that ships inside MJ', () => {
        expect(ResolveConnectorVersion(null, '6.3.0')).toBe('6.3.0');
    });
    it('reads the version of the connector package', () => {
        expect(ResolveConnectorVersion('vitest', '6.3.0')).toBe(ResolvePackageVersion('vitest'));
    });
    it('gives null when the connector package is not installed', () => {
        expect(ResolveConnectorVersion('@memberjunction/no-such-package-xyz', '6.3.0')).toBeNull();
    });
});
