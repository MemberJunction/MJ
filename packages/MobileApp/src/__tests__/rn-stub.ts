import {
    createElement,
    isValidElement,
    type ComponentType,
    type ReactElement,
    type ReactNode,
} from 'react';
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
export const TextInput = 'TextInput';
export const ScrollView = 'ScrollView';

interface StubFlatListProps<ItemT> {
    readonly data: readonly ItemT[] | null | undefined;
    readonly renderItem: (info: {
        readonly item: ItemT;
        readonly index: number;
        readonly separators: {
            readonly highlight: () => void;
            readonly unhighlight: () => void;
            readonly updateProps: (
                select: 'leading' | 'trailing',
                newProps: Record<string, unknown>,
            ) => void;
        };
    }) => ReactNode;
    readonly keyExtractor?: (item: ItemT, index: number) => string;
    readonly ListHeaderComponent?: ComponentType | ReactElement | null;
    readonly ListFooterComponent?: ComponentType | ReactElement | null;
    readonly ListEmptyComponent?: ComponentType | ReactElement | null;
    readonly [key: string]: unknown;
}

function renderListSlot(slot: ComponentType | ReactElement | null | undefined): ReactNode {
    if (!slot) return null;
    if (isValidElement(slot)) return slot;
    if (typeof slot === 'function') return createElement(slot);
    return null;
}

export function FlatList<ItemT>(props: StubFlatListProps<ItemT>): ReactElement {
    const {
        data,
        renderItem,
        keyExtractor,
        ListHeaderComponent,
        ListFooterComponent,
        ListEmptyComponent,
        ...rest
    } = props;
    const noopSeparators = {
        highlight: () => undefined,
        unhighlight: () => undefined,
        updateProps: () => undefined,
    };
    const items = data ?? [];
    const body =
        items.length === 0
            ? renderListSlot(ListEmptyComponent)
            : items.map((item, index) => {
                  const node = renderItem({ item, index, separators: noopSeparators });
                  const key = keyExtractor ? keyExtractor(item, index) : String(index);
                  return createElement('FlatListItem', { key }, node);
              });
    return createElement(
        'FlatList',
        rest,
        renderListSlot(ListHeaderComponent),
        body,
        renderListSlot(ListFooterComponent),
    );
}
export const Pressable = 'Pressable';
export const RefreshControl = 'RefreshControl';
export const Image = 'Image';
export const Share = {
    share: vi.fn(async () => ({ action: 'sharedAction' })),
};
export const ActivityIndicator = 'ActivityIndicator';
export const KeyboardAvoidingView = 'KeyboardAvoidingView';
export const Keyboard = {
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    dismiss: vi.fn(),
};
export const StyleSheet = {
    create: <T>(styles: T): T => styles,
    flatten: <T>(style: T): T => style,
    hairlineWidth: 0.5,
    absoluteFillObject: {},
    absoluteFill: {},
};
export const Linking = {
    openURL: vi.fn(() => Promise.resolve(true)),
    getInitialURL: vi.fn(() => Promise.resolve(null as string | null)),
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
export const Platform = {
    OS: 'ios' as const,
    Version: 18,
    isPad: false,
    isTV: false,
    select: <T>(options: { ios?: T; android?: T; web?: T; default?: T }): T | undefined =>
        options.ios ?? options.default ?? options.android,
};
export const useColorScheme = vi.fn(() => 'light' as 'light' | 'dark' | null);
export const useWindowDimensions = vi.fn(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 }));
export const Dimensions = {
    get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
export const PixelRatio = {
    get: () => 3,
    getFontScale: () => 1,
    getPixelSizeForLayoutSize: (size: number) => Math.round(size * 3),
    roundToNearestPixel: (size: number) => Math.round(size * 3) / 3,
};
export const I18nManager = {
    isRTL: false,
    allowRTL: vi.fn(),
    forceRTL: vi.fn(),
    getConstants: () => ({ isRTL: false }),
};
export const Easing = {
    linear: (t: number) => t,
    ease: (t: number) => t,
    quad: (t: number) => t * t,
    cubic: (t: number) => t * t * t,
    bezier: () => (t: number) => t,
    in: (fn: (t: number) => number) => fn,
    out: (fn: (t: number) => number) => fn,
    inOut: (fn: (t: number) => number) => fn,
};
class StubAnimatedValue {
    private value: number;
    constructor(initial: number) {
        this.value = initial;
    }
    public setValue(next: number): void {
        this.value = next;
    }
    public interpolate(): StubAnimatedValue {
        return this;
    }
    public addListener(): string {
        return 'stub-listener';
    }
    public removeListener(): void {
        /* no-op */
    }
    public removeAllListeners(): void {
        /* no-op */
    }
    public stopAnimation(cb?: (val: number) => void): void {
        cb?.(this.value);
    }
}
const stubAnimation = {
    start: (cb?: (result: { finished: boolean }) => void) => cb?.({ finished: true }),
    stop: () => undefined,
    reset: () => undefined,
};
export const Animated = {
    View: 'Animated.View',
    Text: 'Animated.Text',
    Image: 'Animated.Image',
    ScrollView: 'Animated.ScrollView',
    Value: StubAnimatedValue,
    timing: () => stubAnimation,
    spring: () => stubAnimation,
    decay: () => stubAnimation,
    parallel: () => stubAnimation,
    sequence: () => stubAnimation,
    createAnimatedComponent: <T>(component: T): T => component,
};
export const AppState = {
    currentState: 'active' as const,
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
export const BackHandler = {
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
export const LogBox = {
    ignoreLogs: vi.fn(),
    ignoreAllLogs: vi.fn(),
};
export const AppRegistry = {
    registerComponent: vi.fn(),
    getAppKeys: () => [] as string[],
};
export const DeviceEventEmitter = {
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    emit: vi.fn(),
};
export const NativeModules: Record<string, unknown> = {};
export const TurboModuleRegistry = {
    get: () => null,
    getEnforcing: () => ({}),
};
export class NativeEventEmitter {
    public addListener(): { remove: () => void } {
        return { remove: () => undefined };
    }
    public removeAllListeners(): void {
        /* no-op */
    }
}
