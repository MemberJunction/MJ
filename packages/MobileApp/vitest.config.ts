import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

/**
 * Self-contained Vitest config for the React Native mobile app.
 *
 * RN/Metro transforms differ from the rest of the monorepo, so this package is
 * intentionally NOT wired into the root vitest.config.ts. Tests target pure
 * logic modules; react-native / expo / MMKV are mocked per-test (or in setup.ts)
 * where a module under test transitively imports them.
 */
const srcDir = fileURLToPath(new URL('./src', import.meta.url).href);

const sharedResolve = {
    alias: [
        // Mirror tsconfig `paths`: "@/*" -> "./src/*"
        { find: '@', replacement: srcDir },
        // The real react-native entry is Flow-typed JS Vite can't parse and is a
        // native module. Alias exact `react-native` imports to a lightweight stub for pure-UI tests.
        {
            find: /^react-native$/,
            replacement: fileURLToPath(new URL('./src/__tests__/rn-stub.ts', import.meta.url).href),
        },
    ],
};

export default defineConfig({
    resolve: sharedResolve,
    // html-renderer.tsx uses JSX; use the automatic runtime (react/jsx-runtime).
    esbuild: { jsx: 'automatic' },
    test: {
        projects: [
            {
                resolve: sharedResolve,
                esbuild: { jsx: 'automatic' },
                test: {
                    name: '@memberjunction/mobile-app',
                    environment: 'node',
                    globals: true,
                    setupFiles: ['./src/__tests__/setup.ts'],
                    include: ['src/__tests__/**/*.test.{ts,tsx}'],
                    exclude: ['src/__tests__/plugin-first-signin-flow.test.tsx'],
                    // Same values as `vitest.shared.ts`, restated rather than inherited: this package keeps a
                    // self-contained config on purpose (see above), and extending the shared preset would also
                    // pull in `tsconfigPaths()`, which fights the bespoke `resolve.alias` entries below.
                    // Vitest's 5s default is what made `library-registry.test.ts` flake on a loaded CI runner
                    // (shards 3/6 and 5/6) — the tests take milliseconds; it was the import graph that was slow.
                    testTimeout: 30000,
                    hookTimeout: 30000,
                },
            },
            {
                resolve: sharedResolve,
                esbuild: { jsx: 'automatic' },
                test: {
                    name: '@memberjunction/mobile-app:expo-router',
                    environment: 'node',
                    globals: true,
                    setupFiles: ['./src/__tests__/setup.ts'],
                    include: ['src/__tests__/plugin-first-signin-flow.test.tsx'],
                    deps: {
                        optimizer: {
                            ssr: {
                                enabled: true,
                                include: [
                                    'expo-router',
                                    'expo-router/build/ExpoRoot',
                                    'expo-router/build/testing-library/context-stubs',
                                ],
                                exclude: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
                                esbuildOptions: {
                                    loader: { '.js': 'jsx', '.png': 'dataurl' },
                                    jsx: 'automatic',
                                    define: {
                                        __DEV__: 'false',
                                    },
                                    plugins: [
                                        {
                                            name: 'expo-router-native-leaf-stubs',
                                            setup(build) {
                                                build.onResolve({ filter: /\.png$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-png',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-png' }, () => ({
                                                    contents: 'export default "";',
                                                    loader: 'js',
                                                }));
                                                build.onResolve({ filter: /^expo-modules-core(\/.*)?$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-expo-modules-core',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-expo-modules-core' }, () => ({
                                                    contents: `
                                                        export const Platform = { OS: 'ios' };
                                                        export class EventEmitter { addListener() { return { remove() {} }; } removeAllListeners() {} }
                                                        export const requireNativeModule = () => ({});
                                                        export const requireOptionalNativeModule = () => null;
                                                        export const requireNativeViewManager = () => 'NativeView';
                                                        export const NativeModulesProxy = {};
                                                        export const SharedObject = class {};
                                                        export const NativeModule = class {};
                                                        export class UnavailabilityError extends Error {}
                                                        export class CodedError extends Error {}
                                                    `,
                                                    loader: 'js',
                                                }));
                                                build.onResolve({ filter: /^expo-asset(\/.*)?$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-expo-asset',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-expo-asset' }, () => ({
                                                    contents: 'export const Asset = { fromModule: () => ({ uri: "" }) };',
                                                    loader: 'js',
                                                }));
                                                build.onResolve({ filter: /^expo-constants$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-expo-constants',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-expo-constants' }, () => ({
                                                    contents: 'export default { expoConfig: { scheme: "morecheese", extra: {} }, linkingUri: "morecheese://" };',
                                                    loader: 'js',
                                                }));
                                                build.onResolve({ filter: /^expo-linking$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-expo-linking',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-expo-linking' }, () => ({
                                                    contents: `
                                                        export const createURL = (p = '') => 'morecheese://' + String(p).replace(/^\\/+/, '');
                                                        export const getInitialURL = async () => null;
                                                        export const addEventListener = () => ({ remove() {} });
                                                        export const parse = (u = '') => ({ path: u, queryParams: {} });
                                                        export const openURL = async () => true;
                                                        export default { createURL, getInitialURL, addEventListener, parse, openURL };
                                                    `,
                                                    loader: 'js',
                                                }));
                                                build.onResolve({ filter: /^expo-splash-screen$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-expo-splash-screen',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-expo-splash-screen' }, () => ({
                                                    contents: `
                                                        export const preventAutoHideAsync = async () => true;
                                                        export const hideAsync = async () => true;
                                                        export const hide = () => undefined;
                                                        export const setOptions = () => undefined;
                                                        export default { preventAutoHideAsync, hideAsync, hide, setOptions };
                                                    `,
                                                    loader: 'js',
                                                }));
                                                build.onResolve({ filter: /^react-native-safe-area-context$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-safe-area',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-safe-area' }, () => ({
                                                    contents: `
                                                        import React from 'react';
                                                        export const SafeAreaProvider = ({ children }) => children ?? null;
                                                        export const SafeAreaView = ({ children, ...p }) => React.createElement('SafeAreaView', p, children);
                                                        export const SafeAreaInsetsContext = React.createContext({ top: 0, right: 0, bottom: 20, left: 0 });
                                                        export const SafeAreaFrameContext = React.createContext({ x: 0, y: 0, width: 390, height: 844 });
                                                        export const useSafeAreaInsets = () => ({ top: 0, right: 0, bottom: 20, left: 0 });
                                                        export const useSafeAreaFrame = () => ({ x: 0, y: 0, width: 390, height: 844 });
                                                        export const initialWindowMetrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 20, left: 0 } };
                                                    `,
                                                    loader: 'js',
                                                }));
                                                build.onResolve({ filter: /^react-native-screens$/ }, (args) => ({
                                                    path: args.path,
                                                    namespace: 'stub-rn-screens',
                                                }));
                                                build.onLoad({ filter: /.*/, namespace: 'stub-rn-screens' }, () => ({
                                                    contents: `
                                                        import React from 'react';
                                                        export const enableScreens = () => undefined;
                                                        export const screensEnabled = () => false;
                                                        export const ScreenContainer = ({ children }) => React.createElement('ScreenContainer', null, children);
                                                        export const Screen = ({ children }) => React.createElement('Screen', null, children);
                                                        export const NativeScreen = ({ children }) => React.createElement('NativeScreen', null, children);
                                                        export const ScreenStack = ({ children }) => React.createElement('ScreenStack', null, children);
                                                        export const ScreenStackItem = ({ children }) => React.createElement('ScreenStackItem', null, children);
                                                        export const ScreenStackHeaderConfig = () => null;
                                                        export const ScreenStackHeaderCenterView = () => null;
                                                        export const ScreenStackHeaderLeftView = () => null;
                                                        export const ScreenStackHeaderRightView = () => null;
                                                        export const ScreenStackHeaderBackButtonImage = () => null;
                                                        export const ScreenStackHeaderSearchBarView = () => null;
                                                        export const ScreenStackHeaderSubview = () => null;
                                                        export const FullWindowOverlay = ({ children }) => children ?? null;
                                                        export const SearchBar = () => null;
                                                        export const isSearchBarAvailableForCurrentPlatform = false;
                                                    `,
                                                    loader: 'js',
                                                }));
                                            },
                                        },
                                    ],
                                },
                            },
                        },
                    },
                    server: {
                        deps: {
                            inline: [/expo-router/, /@react-navigation/, /@expo\/metro-runtime/],
                        },
                    },
                    testTimeout: 30000,
                    hookTimeout: 30000,
                },
            },
        ],
    },
});
