import { vi } from 'vitest';

/**
 * Minimal `react-native` stand-in for tests.
 *
 * The real `react-native` entry point is Flow-typed JS (`import typeof …`) that
 * Vite/Rollup cannot parse, and it's a native module regardless. The mobile app's
 * pure UI modules only need host-component tags + a couple of statics, so we alias
 * `react-native` to this stub (see vitest.config.ts). Primitives are plain string
 * tags so a rendered element tree is trivial to introspect; `Linking.openURL` is a
 * spy tests can assert against.
 */
export const View = 'View';
export const Text = 'Text';
export const ScrollView = 'ScrollView';
export const Pressable = 'Pressable';
export const Image = 'Image';
export const ActivityIndicator = 'ActivityIndicator';
export const KeyboardAvoidingView = 'KeyboardAvoidingView';
export const Keyboard = { addListener: vi.fn(() => ({ remove: vi.fn() })) };
export const StyleSheet = { create: <T>(styles: T): T => styles, hairlineWidth: 0.5, absoluteFillObject: {} };
export const Linking = {
    openURL: vi.fn(() => Promise.resolve(true)),
    getInitialURL: vi.fn(() => Promise.resolve(null as string | null)),
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
export const Platform = {
    OS: 'ios' as const,
    select: <T>(options: { ios?: T; android?: T; default?: T }): T | undefined =>
        options.ios ?? options.default ?? options.android,
};
export const useColorScheme = vi.fn(() => 'light' as 'light' | 'dark' | null);
export const useWindowDimensions = vi.fn(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 }));
export const AppState = {
    currentState: 'active' as const,
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
export const BackHandler = {
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
