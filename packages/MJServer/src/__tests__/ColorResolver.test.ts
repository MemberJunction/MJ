import { describe, it, expect, vi } from 'vitest';
import type { AppContext } from '../types.js';

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Query: noop,
        Subscription: noop,
        Ctx: noop,
        PubSub: noop,
        Root: noop,
        Field: noop,
        Int: class {},
        ObjectType: noop,
        PubSubEngine: class {},
    };
});

vi.mock('../directives/index.js', () => ({
    Public: () => () => undefined,
}));

import { ColorResolver } from '../resolvers/ColorResolver.js';

describe('ColorResolver', () => {
    it('returns the 6 sample colors and publishes a COLOR notification', async () => {
        const resolver = new ColorResolver();
        const publish = vi.fn();

        const colors = await resolver.colors({} as AppContext, { publish } as never);

        expect(colors).toHaveLength(6);
        expect(colors.map((c) => c.name)).toEqual(['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple']);
        expect(colors[0].ID).toBe(1);
        expect(Number.isNaN(Date.parse(colors[0].createdZ))).toBe(false);
        expect(publish).toHaveBeenCalledWith('COLOR', { message: 'Colors were requested!' });
    });

    it('formats ColorNotification in colorSubscription with a Date timestamp', () => {
        const resolver = new ColorResolver();
        const notification = resolver.colorSubscription({ message: 'Hello' });
        expect(notification.message).toBe('Hello');
        expect(notification.date).toBeInstanceOf(Date);
    });
});
