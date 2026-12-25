import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../types.js';

const h = vi.hoisted(() => ({
    cpus: vi.fn(() => [{ model: 'Mock CPU' }]),
    platform: vi.fn(() => 'linux'),
    arch: vi.fn(() => 'x64'),
    hostname: vi.fn(() => 'mj-api-host'),
    requireSystemUserFields: [] as string[],
    publicFields: [] as string[],
}));

vi.mock('node:os', () => ({
    default: {
        cpus: h.cpus,
        platform: h.platform,
        arch: h.arch,
        hostname: h.hostname,
    },
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Query: noop,
        Ctx: noop,
        Info: noop,
        Field: noop,
        Int: class {},
        ObjectType: noop,
    };
});

vi.mock('../directives/index.js', () => ({
    Public: () => (_target: object, propertyKey?: string | symbol) => {
        if (propertyKey !== undefined) h.publicFields.push(String(propertyKey));
    },
    RequireSystemUser: () => (_target: object, propertyKey?: string | symbol) => {
        if (propertyKey !== undefined) h.requireSystemUserFields.push(String(propertyKey));
    },
}));

import { InfoResolver } from '../resolvers/InfoResolver.js';

describe('InfoResolver', () => {
    beforeEach(() => {
        h.cpus.mockReturnValue([{ model: 'Mock CPU' }]);
    });

    it('gates sensitive host fields with @RequireSystemUser and leaves Version @Public', () => {
        expect(h.requireSystemUserFields).toEqual(expect.arrayContaining(['Platform', 'Arch', 'CpuModel', 'Hostname']));
        expect(h.publicFields).toEqual(expect.arrayContaining(['Version', 'Info']));
    });

    it('returns system info for a system user context', () => {
        const resolver = new InfoResolver();
        const info = resolver.Info({ userPayload: { isSystemUser: true } } as AppContext);

        expect(typeof info.Version).toBe('string');
        expect(info.Version.length).toBeGreaterThan(0);
        expect(info.IsSystemUser).toBe(true);
        expect(info.Platform).toBe('linux');
        expect(info.Arch).toBe('x64');
        expect(info.CpuModel).toBe('Mock CPU');
        expect(info.Hostname).toBe('mj-api-host');
    });

    it('handles missing context/userPayload and empty os.cpus() without throwing', () => {
        h.cpus.mockReturnValueOnce([]);
        const resolver = new InfoResolver();

        const info = resolver.Info(undefined as unknown as AppContext);
        expect(info.IsSystemUser).toBe(false);
        expect(info.CpuModel).toBe('');
    });
});
